#!/usr/bin/env bash
# Firm rule: only the1mills and ORESoftware may merge or commit to main in atto-lang.
# Adds the standard ruleset to active public repos that lack it, then re-reads to verify.
# Never edits or deletes an existing ruleset; altered ones are only reported.
# Usage: ensure-main-rule.sh [--dry-run]
# Exit: 0 = all covered, 1 = needs attention, 2 = could not complete the check.
set -uo pipefail
ORG=atto-lang
TEAM=main-maintainers
WANT_MEMBERS="oresoftware the1mills"
NAME="main - only the1mills and ORESoftware may update"
DRY=0
case "${1:-}" in "") ;; --dry-run) DRY=1 ;; *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;; esac
T=$(mktemp -d) || exit 2
trap 'rm -rf "$T"' EXIT
die() { echo "CHECK FAILED: $*" >&2; exit 2; }

fetch() { # $1 = output file; one JSON line per repo: name, visibility, archived, state
  gh api graphql --paginate -f query='query($endCursor:String){organization(login:"'$ORG'"){repositories(first:50,after:$endCursor){totalCount pageInfo{hasNextPage endCursor} nodes{name visibility isArchived rulesets(first:50){nodes{name enforcement target conditions{refName{include exclude}} bypassActors(first:20){nodes{bypassMode organizationAdmin repositoryRoleName deployKey actor{... on Team{slug}}}} rules(first:50){nodes{type}}}}}}}}' > "$T/raw" || return 1
  jq -se 'all(.[]; .errors==null) and ((map(.data.organization.repositories.nodes|length)|add)==.[0].data.organization.repositories.totalCount)' "$T/raw" >/dev/null || return 1
  jq -c --arg n "$NAME" --arg t "$TEAM" '
    def good: .enforcement=="ACTIVE" and .target=="BRANCH"
      and .conditions.refName.include==["refs/heads/main"] and .conditions.refName.exclude==[]
      and (.bypassActors.nodes|length==1 and .[0].actor.slug==$t and .[0].bypassMode=="ALWAYS")
      and (([.rules.nodes[].type]) as $r | ["CREATION","DELETION","UPDATE"]-$r==[]);
    .data.organization.repositories.nodes[]
    | {name,visibility,archived:.isArchived,state:(if any(.rulesets.nodes[];good) then "ok"
        elif any(.rulesets.nodes[];.name==$n) then "altered" else "missing" end)}' "$T/raw" > "$1"
}
pick() { jq -r --arg s "$2" 'select(.visibility=="PUBLIC" and (.archived|not) and .state==$s)|.name' "$1"; }

members=$(gh api "orgs/$ORG/teams/$TEAM/members" --jq '[.[].login|ascii_downcase]|sort|join(" ")') || die "could not read team $TEAM"
team_id=$(gh api "orgs/$ORG/teams/$TEAM" --jq .id) || die "could not read team id"
fetch "$T/before" || die "could not read all repositories"

rc=0
if [ "$members" != "$WANT_MEMBERS" ]; then
  echo "WARNING: team $TEAM members are [$members], expected [$WANT_MEMBERS]. Adding nothing."
  DRY=1; rc=1
fi

jq -n --arg n "$NAME" --argjson id "$team_id" '{name:$n,target:"branch",enforcement:"active",
  bypass_actors:[{actor_id:$id,actor_type:"Team",bypass_mode:"always"}],
  conditions:{ref_name:{include:["refs/heads/main"],exclude:[]}},
  rules:[{type:"creation"},{type:"update"},{type:"deletion"}]}' > "$T/rule.json" || die "could not build rule"

pick "$T/before" missing > "$T/missing"
while IFS= read -r r; do
  if [ $DRY = 1 ]; then echo "MISSING (not added): $r"; rc=1
  elif gh api -X POST "repos/$ORG/$r/rulesets" --input "$T/rule.json" >/dev/null 2>"$T/err" </dev/null; then echo "ADDED: $r"
  else echo "ADD FAILED: $r: $(head -1 "$T/err")"; rc=1; fi
done < "$T/missing"

if [ $DRY = 0 ] && [ -s "$T/missing" ]; then fetch "$T/after" || die "rules were posted but could not be verified"
else cp "$T/before" "$T/after"; fi
for r in $(pick "$T/after" altered); do echo "ALTERED (left alone): $r"; rc=1; done
if [ $DRY = 0 ]; then for r in $(pick "$T/after" missing); do echo "STILL MISSING: $r"; rc=1; done; fi
echo "COVERED: $(pick "$T/after" ok | wc -l | tr -d ' ') of $(jq -r 'select(.visibility=="PUBLIC" and (.archived|not)).name' "$T/after" | wc -l | tr -d ' ') active public repos"
echo "PRIVATE (free plan cannot enforce): $(jq -r 'select(.visibility!="PUBLIC" and (.archived|not)).name' "$T/after" | sort | paste -sd, - | sed 's/,/, /g')"
exit $rc
