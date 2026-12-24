#!/bin/sh
# Starts one agent workspace in CodaqDev exactly as services/api/src/agent/sandbox.ts does.
set -e
D=${PROBE_DIR:-/tmp/codaq-probe}; mkdir -p $D
export AWS_DEFAULT_REGION=us-east-1
TOKEN=$(python3 -c 'import secrets;print(secrets.token_urlsafe(24))')
URL=$(aws s3 presign s3://codaqdev-dataprojectsf557742b-bth87o9fnaxv/_codaq/daemon.mjs --expires-in 300)
OV=$(python3 -c "import json,sys;print(json.dumps({'containerOverrides':[{'name':'workspace','environment':[{'name':'SANDBOX_TOKEN','value':sys.argv[1]},{'name':'CODAQ_DAEMON_URL','value':sys.argv[2]}]}]}))" "$TOKEN" "$URL")
ARN=$(aws ecs run-task --cluster codaq-dev-runner --task-definition codaq-dev-agent:1 --launch-type FARGATE --count 1 \
  --network-configuration 'awsvpcConfiguration={subnets=[subnet-056d6aa34789372fe,subnet-05946bc941fb63a2e],securityGroups=[sg-063c9c2b17cf5ffd7],assignPublicIp=ENABLED}' \
  --overrides "$OV" --tags key=codaq:agent,value=audit-probe --query 'tasks[0].taskArn' --output text)
echo "$TOKEN" > $D/token; echo "$ARN" > $D/arn
echo "task $ARN"
