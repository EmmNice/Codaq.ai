#!/usr/bin/env bash
# iOS builds on an AWS EC2 Mac (Apple requires a Mac to build iOS apps).
#
#   infra/scripts/ios-mac.sh up        allocate a Mac host (24 h minimum, ~$15.60 for mac2.metal)
#                                      and start macOS on it, managed through SSM (no SSH, no open ports)
#   infra/scripts/ios-mac.sh build [profile]
#                                      eas build --local for iOS on the Mac (profile: production by default),
#                                      then uploads the .ipa to EAS for a shareable link. Uses the
#                                      Apple signing credentials stored in EAS (needs an Apple Developer account).
#   infra/scripts/ios-mac.sh status    host, instance, SSM state and when the host may be released
#   infra/scripts/ios-mac.sh down      stop the instance and release the host (allowed 24 h after allocation)
#
# Needs: EXPO_TOKEN in the environment; quota "Running Dedicated mac2 Hosts" >= 1.
# Billing: AWS bills the host per second with a 24-hour minimum from allocation, whether or not
# a build runs. Run `down` when done or it keeps billing (~$0.65/h, ~$475/month for mac2.metal).
set -euo pipefail
REGION="${AWS_REGION:-us-east-1}"
TYPE="${MAC_TYPE:-mac2.metal}"
NAME="codaq-ios-builder"
REPO="${REPO_URL:-https://github.com/EmmNice/Codaq.ai.git}"
BRANCH="${BRANCH:-feat/platform-foundation}"
aws() { command aws --region "$REGION" "$@"; }

host_id() { aws ec2 describe-hosts --filter "Name=tag:Name,Values=$NAME" "Name=state,Values=available,pending" --query "Hosts[0].HostId" --output text; }
instance_id() { aws ec2 describe-instances --filters "Name=tag:Name,Values=$NAME" "Name=instance-state-name,Values=pending,running,stopping,stopped" --query "Reservations[0].Instances[0].InstanceId" --output text; }

ensure_role() {
  if ! aws iam get-instance-profile --instance-profile-name "$NAME" >/dev/null 2>&1; then
    aws iam create-role --role-name "$NAME" --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
    aws iam attach-role-policy --role-name "$NAME" --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
    aws iam create-instance-profile --instance-profile-name "$NAME" >/dev/null
    aws iam add-role-to-instance-profile --instance-profile-name "$NAME" --role-name "$NAME"
    sleep 15
  fi
}

up() {
  local h; h=$(host_id)
  if [ "$h" = "None" ] || [ -z "$h" ]; then
    for az in a b c d; do
      h=$(aws ec2 allocate-hosts --instance-type "$TYPE" --availability-zone "${REGION}${az}" --quantity 1 \
        --tag-specifications "ResourceType=dedicated-host,Tags=[{Key=Name,Value=$NAME}]" --query "HostIds[0]" --output text 2>/dev/null) && break || h=""
    done
    [ -n "$h" ] || { echo "Couldn't allocate a $TYPE host (quota or capacity)."; exit 1; }
    echo "allocated host $h (billing starts now, 24 h minimum)"
  fi
  local i; i=$(instance_id)
  if [ "$i" = "None" ] || [ -z "$i" ]; then
    ensure_role
    local ami; ami=$(aws ec2 describe-images --owners amazon --filters "Name=name,Values=amzn-ec2-macos-*" "Name=architecture,Values=arm64_mac" \
      --query "sort_by(Images,&CreationDate)[-1].ImageId" --output text)
    local az; az=$(aws ec2 describe-hosts --host-ids "$h" --query "Hosts[0].AvailabilityZone" --output text)
    local subnet; subnet=$(aws ec2 describe-subnets --filters "Name=availability-zone,Values=$az" "Name=default-for-az,Values=true" --query "Subnets[0].SubnetId" --output text)
    i=$(aws ec2 run-instances --image-id "$ami" --instance-type "$TYPE" --placement "HostId=$h" --subnet-id "$subnet" \
      --iam-instance-profile "Name=$NAME" --block-device-mappings 'DeviceName=/dev/sda1,Ebs={VolumeSize=200,VolumeType=gp3}' \
      --metadata-options HttpTokens=required --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME}]" \
      --query "Instances[0].InstanceId" --output text)
    echo "launched $i ($ami); macOS takes 10-20 minutes to boot the first time"
  fi
  for _ in $(seq 1 60); do
    [ "$(aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$i" --query "InstanceInformationList[0].PingStatus" --output text)" = "Online" ] && { echo "Mac $i is online"; return; }
    sleep 30
  done
  echo "Mac $i is not online in SSM yet; run status again in a few minutes."
}

run() { # run a shell script on the Mac as ec2-user and print its output
  local i; i=$(instance_id)
  local cmd; cmd=$(aws ssm send-command --instance-ids "$i" --document-name AWS-RunShellScript --timeout-seconds 7200 \
    --parameters "$(python3 -c 'import json,sys;print(json.dumps({"commands":["sudo -u ec2-user -i bash -lc "+json.dumps(sys.argv[1])],"executionTimeout":["7200"]}))' "$1")" \
    --query "Command.CommandId" --output text)
  while :; do
    local s; s=$(aws ssm get-command-invocation --command-id "$cmd" --instance-id "$i" --query Status --output text 2>/dev/null || echo Pending)
    case "$s" in Success|Failed|Cancelled|TimedOut) break ;; esac
    sleep 20
  done
  aws ssm get-command-invocation --command-id "$cmd" --instance-id "$i" --query StandardOutputContent --output text | tail -60
  aws ssm get-command-invocation --command-id "$cmd" --instance-id "$i" --query StandardErrorContent --output text | tail -20
  [ "$s" = "Success" ]
}

build() {
  : "${EXPO_TOKEN:?set EXPO_TOKEN}"
  local profile="${1:-production}"
  run "set -e
    command -v brew >/dev/null || NONINTERACTIVE=1 /bin/bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)\"
    eval \"\$(/opt/homebrew/bin/brew shellenv)\"
    brew list node@22 >/dev/null 2>&1 || brew install node@22 cocoapods fastlane
    export PATH=/opt/homebrew/opt/node@22/bin:\$PATH
    xcodebuild -version || { echo 'Xcode is missing on this macOS image'; exit 1; }
    rm -rf ~/codaq && git clone --depth 1 --branch $BRANCH $REPO ~/codaq
    cd ~/codaq && npm ci --ignore-scripts && npm run build -w @codaq/core
    cd mobile && npm ci
    export EXPO_TOKEN=$EXPO_TOKEN
    npx eas-cli@latest build --platform ios --profile $profile --local --non-interactive --output ~/codaq-ios.ipa
    npx eas-cli@latest upload --platform ios --build-path ~/codaq-ios.ipa --non-interactive"
}

status() {
  local h; h=$(host_id); local i; i=$(instance_id)
  echo "host: $h"; [ "$h" != "None" ] && aws ec2 describe-hosts --host-ids "$h" --query "Hosts[0].[HostProperties.InstanceType,State,AllocationTime]" --output text
  echo "instance: $i"; [ "$i" != "None" ] && aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$i" --query "InstanceInformationList[0].[PingStatus,PlatformName,PlatformVersion]" --output text
  return 0
}

down() {
  local i; i=$(instance_id); local h; h=$(host_id)
  [ "$i" != "None" ] && aws ec2 terminate-instances --instance-ids "$i" >/dev/null && echo "terminating $i (the host scrubs for ~1 h before it can be released)"
  [ "$h" != "None" ] && { aws ec2 release-hosts --host-ids "$h" --query "Unsuccessful" --output text; echo "release requested for $h (refused if under 24 h old or still scrubbing: run down again later)"; }
}

case "${1:-}" in up) up ;; build) shift; build "$@" ;; status) status ;; down) down ;; *) sed -n 2,18p "$0"; exit 1 ;; esac
