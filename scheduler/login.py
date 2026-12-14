"""Seed Docker's private session volume via stdin. No password in argv or environment."""
import argparse
from getpass import getpass
import json
from pathlib import Path
import subprocess
from urllib.request import Request, urlopen

parser = argparse.ArgumentParser()
parser.add_argument('--login-file', type=Path)
parser.add_argument('--local-url', required=True)
args = parser.parse_args()
config = json.loads(Path('.stock-local/config.json').read_text(encoding='utf-8-sig'))
if args.login_file:
    fields = dict(line.split(':', 1) for line in args.login_file.read_text(encoding='utf-8-sig').splitlines() if ':' in line)
    username, password = fields['用户名'].strip(), fields['密码'].strip()
else:
    username, password = input('闲鱼用户名  '), getpass('闲鱼密码  ')
req = Request(args.local_url.rstrip('/') + '/api/v1/auth/login',
              data=json.dumps(dict(username=username, password=password)).encode(),
              headers={'Content-Type': 'application/json'})
with urlopen(req, timeout=15) as res:
    token = json.load(res)['refresh_token']
if not token:
    raise SystemExit('登录未返回刷新令牌')
seed = json.dumps(dict(xianyuUrl=config['xianyuUrl'].rstrip('/'), refreshToken=token)).encode()
subprocess.run(['docker', 'compose', '-f', 'scheduler/compose.yaml', 'run', '--rm', '--no-deps', '-T',
                'stock', 'node', '-e',
                """const fs = require('node:fs')
                fs.writeFileSync('/home/node/session.json', fs.readFileSync(0), {mode: 0o600})"""],
               input=seed, check=True)
