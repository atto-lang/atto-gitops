# Start of every generated job. Installs what GitHub's ubuntu-24.04 image already has.
set -u
sudo chmod 1777 /tmp
mkdir -p "$HOME/work" "$HOME/steps"
export W="$HOME/work"
rc_all=0
# GitHub stops at the first failed step. This keeps going, to show every failure in one run.
step() {
  local start=$SECONDS rc
  echo "::STEP $1"
  ( cd "$W" && exec bash -e "$2" </dev/null )
  rc=$?
  echo "::RESULT rc=$rc $((SECONDS - start))s $1"
  [ "$rc" = 0 ] || rc_all=1
}
checkout() { # repo ref path, sparse patterns on stdin
  local patterns
  patterns=$(cat)
  mkdir -p "$3"; cd "$3"
  git init -q
  git remote add origin "https://github.com/$1.git"
  if [ -n "$patterns" ]; then
    git config remote.origin.promisor true
    git config remote.origin.partialclonefilter blob:none
    git sparse-checkout init --no-cone
    printf '%s\n' "$patterns" | git sparse-checkout set --no-cone --stdin
    git fetch -q --depth 1 --filter=blob:none origin "$2"
  else
    git fetch -q --depth 1 origin "$2"
  fi
  git checkout -q --detach FETCH_HEAD
  echo "$1 at $(git rev-parse HEAD)"
}
install_node() { # exact version
  local a=x64 f
  [ "$(uname -m)" = aarch64 ] && a=arm64
  f="node-v$1-linux-$a.tar.xz"
  cd /tmp
  curl -fsSO "https://nodejs.org/dist/v$1/$f"
  curl -fsS "https://nodejs.org/dist/v$1/SHASUMS256.txt" | grep " $f\$" | sha256sum -c -
  sudo tar -xJf "$f" -C /usr/local --strip-components=1
  node --version
}
install_java() { # major version, Temurin
  local a=x64 meta
  [ "$(uname -m)" = aarch64 ] && a=aarch64
  cd /tmp
  meta=$(curl -fsS "https://api.adoptium.net/v3/assets/latest/$1/hotspot?architecture=$a&image_type=jdk&os=linux&vendor=eclipse")
  curl -fsSL -o jdk.tar.gz "$(jq -r '.[0].binary.package.link' <<<"$meta")"
  echo "$(jq -r '.[0].binary.package.checksum' <<<"$meta")  jdk.tar.gz" | sha256sum -c -
  sudo mkdir -p /opt/jdk
  sudo tar -xzf jdk.tar.gz -C /opt/jdk --strip-components=1
  sudo ln -sf /opt/jdk/bin/* /usr/local/bin/
  java -version
}
export -f checkout install_node install_java
{
  sudo apt-get update -qq &&
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq build-essential clang cmake curl git jq \
    libclang-rt-18-dev libssl-dev openjdk-17-jdk-headless python3 xz-utils
} >/tmp/setup.log 2>&1 || { tail -20 /tmp/setup.log; echo '::SETUP FAILED packages'; exit 3; }
if ! command -v cargo >/dev/null; then
  { curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --profile minimal; } >/tmp/rust.log 2>&1 ||
    { tail -20 /tmp/rust.log; echo '::SETUP FAILED rust'; exit 3; }
  export PATH="$HOME/.cargo/bin:$PATH"
fi
echo "::ENV $(uname -m) | $(gcc --version | head -1) | $(clang --version | head -1) | $(rustc --version)"
