#!/usr/bin/env ruby
# Turns each job of a GitHub Actions workflow into a standalone bash script.
# `run` steps are copied verbatim. Supported actions: checkout, setup-node, setup-java.
# Anything else stops with an error, so a step is never silently dropped.
# Usage: workflow-to-script.rb OWNER/REPO COMMIT WORKFLOW.yml arm64|amd64 OUTDIR
require 'yaml'
require 'shellwords'

repo, sha, file, arch, outdir = ARGV
abort "usage: #{$0} OWNER/REPO COMMIT WORKFLOW.yml arm64|amd64 OUTDIR" unless outdir
abort 'COMMIT must be a full SHA' unless sha =~ /\A\h{40}\z/
abort 'arch must be arm64 or amd64' unless %w[arm64 amd64].include?(arch)

def only!(hash, allowed, where)
  extra = hash.keys.map(&:to_s) - allowed
  abort "unsupported in #{where}: #{extra.join(', ')}" unless extra.empty?
end

def expand(text, matrix)
  out = text.to_s.gsub(/\$\{\{\s*matrix\.([\w-]+)\s*\}\}/) { matrix.fetch($1).to_s }
  abort "unsupported expression: #{out[/\$\{\{.*?\}\}/]}" if out.include?('${{')
  out
end

wf = YAML.load_file(file)
# YAML 1.1 reads the key `on` as true.
only!(wf, %w[name on true permissions concurrency jobs], file)
setup = File.read(File.join(__dir__, 'job-setup.sh'))

wf['jobs'].each do |id, job|
  only!(job, %w[name runs-on strategy env steps timeout-minutes permissions], "job #{id}")
  strategy = job['strategy'] || {}
  only!(strategy, %w[matrix fail-fast], "#{id}.strategy")
  matrix = strategy['matrix'] || {}
  rows = matrix.reject { |k, _| k == 'include' }
  abort "#{id}: matrix mixes include with lists, or has exclude" if matrix.key?('exclude') || (matrix.key?('include') && !rows.empty?)
  rows = rows.map { |k, vs| vs.map { |v| [k, v] } }
  combos = matrix['include'] || (rows.empty? ? [{}] : rows[0].product(*rows[1..-1]).map(&:to_h))

  combos.each do |combo|
    runner = expand(job['runs-on'], combo)
    abort "#{id}: only ubuntu runners are supported, not #{runner}" unless runner.start_with?('ubuntu-')
    label = [id, *combo.values].join('.').gsub(/[^\w.-]/, '_')
    if combo.values.any? { |v| v.to_s == runner } && runner.end_with?('-arm') != (arch == 'arm64')
      warn "skipped #{label}: not an #{arch} runner"
      next
    end
    out = setup.dup
    (job['env'] || {}).each { |k, v| out << "export #{k}=#{Shellwords.escape(expand(v, combo))}\n" }
    job['steps'].each_with_index do |step, i|
      only!(step, %w[name uses run with], "#{id} step #{i + 1}")
      with = step['with'] || {}
      case step['uses'].to_s[/\A[^@]+/]
      when 'actions/checkout'
        only!(with, %w[persist-credentials repository ref path sparse-checkout sparse-checkout-cone-mode], 'checkout')
        abort 'cone-mode sparse checkout is not supported' if with['sparse-checkout'] && with['sparse-checkout-cone-mode'] != false
        source = with['repository'] || repo
        name = "checkout #{source}"
        args = [source, with['ref'] || (source == repo ? sha : 'HEAD'), with['path'] || '.'].map { |a| Shellwords.escape(expand(a, combo)) }
        body = "checkout #{args.join(' ')} <<'PATTERNS'\n#{with['sparse-checkout']}PATTERNS"
      when 'actions/setup-node'
        only!(with, %w[node-version], 'setup-node')
        name = "node #{with['node-version']}"
        body = "install_node #{Shellwords.escape(with['node-version'].to_s)}"
      when 'actions/setup-java'
        only!(with, %w[distribution java-version], 'setup-java')
        abort 'only the temurin distribution is supported' unless with['distribution'] == 'temurin'
        name = "java #{with['java-version']}"
        body = "install_java #{Shellwords.escape(with['java-version'].to_s)}"
      when nil
        body = expand(step.fetch('run'), combo).chomp
        name = step['name'] || body.lines.first.strip[0, 70]
      else
        abort "unsupported action: #{step['uses']}"
      end
      out << "cat > \"$HOME/steps/#{i}.sh\" <<'LOCAL_CI_STEP'\n#{body}\nLOCAL_CI_STEP\n"
      out << "step #{Shellwords.escape(name)} \"$HOME/steps/#{i}.sh\"\n"
    end
    out << "echo \"::JOB rc=$rc_all\"\nexit $rc_all\n"
    path = File.join(outdir, "#{repo.split('/').last}.#{label}.#{arch}.sh")
    File.write(path, out)
    puts path
  end
end
