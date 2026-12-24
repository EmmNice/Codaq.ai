#!/bin/sh
# Usage: exec.sh '<shell command>' [timeoutSec]  — runs a command through the real relay Lambda + daemon.
D=${PROBE_DIR:-/tmp/codaq-probe}
export AWS_DEFAULT_REGION=us-east-1
IP=$(cat $D/ip); TOKEN=$(cat $D/token); T=${2:-60}
python3 -c "import json,sys;print(json.dumps({'ip':sys.argv[1],'token':sys.argv[2],'method':'POST','path':'/exec','body':{'command':sys.argv[3],'timeoutSec':int(sys.argv[4])},'timeoutMs':(int(sys.argv[4])+20)*1000}))" "$IP" "$TOKEN" "$1" "$T" > $D/req.json
aws lambda invoke --function-name codaq-dev-agent-relay --cli-read-timeout 400 --payload fileb://$D/req.json $D/out.json > /dev/null
python3 -c "import json;d=json.load(open('$D/out.json'));b=d.get('body',{});print('status',d.get('status'),'exit',b.get('exitCode'),'ms',b.get('durationMs'));print(b.get('stdout','')[-3500:]);print('STDERR:',b.get('stderr','')[-1500:] if b.get('stderr') else '', b.get('error',''))"
