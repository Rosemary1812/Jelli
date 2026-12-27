"""Run the real WKWebView audit with a reachable network tripwire."""
import http.server
import os
from pathlib import Path
import subprocess
import sys
import threading
import urllib.request

requests = []
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  requests.append(self.path)
  self.send_response(200)
  self.send_header('Access-Control-Allow-Origin','*')
  self.end_headers()
  self.wfile.write(b'network tripwire')
 def log_message(self,*args): pass

server=http.server.ThreadingHTTPServer(('127.0.0.1',19991),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
 assert urllib.request.urlopen('http://127.0.0.1:19991/control').read()==b'network tripwire'
 requests.clear()
 root=Path(__file__).resolve().parents[1]
 cli=os.environ.get('NSH_BIN',str(root/'toolchain/nsh/target/debug/nsh'))
 result=subprocess.run([root / "scripts/nsh-isolated", cli,'test','app/GenUISecurity.test.tsx','--target','macos'],cwd=root)
 if requests:
  print('FAILED: generated page reached network',requests)
  sys.exit(1)
 print('Network tripwire: zero page requests')
 sys.exit(result.returncode)
finally:
 server.shutdown()
