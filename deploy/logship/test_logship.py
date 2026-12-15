"""Unit tests for logship.py. Run: python3 -I -m unittest discover -s deploy/logship -p 'test_*.py'"""
import http.server
import json
import os
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import logship as ls  # noqa: E402


class Classify(unittest.TestCase):
    def test_gotrue(self):
        self.assertIsNone(ls.classify("auth", '{"level":"info","msg":"Request received"}'))
        r = ls.classify("auth", '{"level":"error","msg":"database error","error":"connection refused","path":"/token?grant_type=password","status":500}')
        self.assertEqual((r["severity"], r["module"]), (40, "infra.auth"))
        self.assertEqual(r["message"], "database error: connection refused")
        self.assertEqual(r["context"]["path"], "/token")
        self.assertEqual(ls.classify("auth", '{"level":"fatal","msg":"boom"}')["severity"], 50)

    def test_storage_pino(self):
        self.assertIsNone(ls.classify("storage", '{"level":30,"msg":"request completed"}'))
        self.assertIsNone(ls.classify("storage", "(node:1) [FSTDEP017] DeprecationWarning: x"))
        r = ls.classify("storage", '{"level":50,"msg":"Upload failed","err":{"message":"ENOSPC"},"req":{"method":"POST","url":"/object/a?token=x"},"res":{"statusCode":500}}')
        self.assertEqual(r["severity"], 40)
        self.assertEqual(r["message"], "Upload failed: ENOSPC")
        self.assertEqual(r["context"], {"service": "storage", "method": "POST", "path": "/object/a", "status": 500})

    def test_realtime(self):
        self.assertIsNone(ls.classify("realtime", "10:46:36.924 [info] Janitor started"))
        self.assertIsNone(ls.classify("realtime", "11:08:38.846 [notice]     :alarm_handler: x"))
        self.assertEqual(ls.classify("realtime", "10:46:36.924 [error] Replication slot lost")["severity"], 40)
        self.assertEqual(ls.classify("realtime", "10:46:36.924 [warning] slow")["severity"], 30)

    def test_nginx(self):
        ok = '172.21.0.8 - - [12/Dec/2026:13:04:19 +0000] "GET /rest/v1/devices?select=* HTTP/1.1" 200 432 "-" "x"'
        self.assertIsNone(ls.classify("gateway", ok))
        bad = '172.21.0.8 - - [12/Dec/2026:13:04:19 +0000] "POST /rest/v1/rpc/x?email=eq.bob@x.com HTTP/1.1" 502 157 "-" "x"'
        r = ls.classify("gateway", bad)
        self.assertEqual(r["message"], "HTTP 502 for POST /rest/v1/rpc/x")
        self.assertNotIn("bob", json.dumps(r))
        err = '2026/12/12 13:00:00 [error] 29#29: *1 connect() failed (111: Connection refused) while connecting to upstream, client: 172.21.0.1, server: _, request: "GET /auth/v1/x?a=b HTTP/1.1"'
        r = ls.classify("gateway", err)
        self.assertEqual(r["message"], "connect() failed (111: Connection refused) while connecting to upstream")
        self.assertIsNone(ls.classify("web", '2026/12/12 13:00:00 [error] 29#29: *1 open() "/x" failed (2: No such file or directory), client: 1.2.3.4'))
        self.assertIsNone(ls.classify("web", "2026/12/12 13:00:00 [notice] 1#1: start worker processes"))

    def test_postgrest(self):
        self.assertIsNone(ls.classify("rest", "12/Dec/2026:13:01:12 +0000: Schema cache loaded in 1.3 milliseconds"))
        r = ls.classify("rest", "12/Dec/2026:13:01:12 +0000: Connection error: could not connect to server")
        self.assertEqual(r["severity"], 40)
        self.assertEqual(ls.classify("rest", "12/Dec/2026:13:01:12 +0000: Failed. Attempting to reconnect")["severity"], 30)

    def test_edge_runtime(self):
        self.assertEqual(ls.classify("functions", "wall clock duration warning: isolate: c74917a3-a991-479c-acb0-c5e4bcd2e512")["severity"], 30)
        self.assertEqual(ls.classify("functions", "worker boot error: SyntaxError")["severity"], 40)
        # function console output is logged by the functions themselves
        self.assertIsNone(ls.classify("functions", "agent-ingest failed: boom"))
        self.assertIsNone(ls.classify("functions", "serving the request with /home/deno/functions/main"))

    def test_postgres(self):
        p = " 2026-12-12 13:07:00.005 UTC [40] "
        self.assertIsNone(ls.classify("db", p + "00000 LOG:  cron job 22 starting: SELECT public.import_job_failures()"))
        self.assertIsNone(ls.classify("db", p + "00000 LOG:  duration: 12.5 ms  statement: SELECT 1"))
        r = ls.classify("db", p + "00000 LOG:  duration: 2345.678 ms  statement: SELECT * FROM t WHERE email = 'bob@x.com' AND n > 42")
        self.assertEqual((r["severity"], r["module"]), (30, "infra.db.slow"))
        self.assertEqual(r["message"], "Slow statement (2346 ms): SELECT * FROM t WHERE email = ? AND n > ?")
        self.assertEqual(r["context"]["duration_ms"], 2346)
        r = ls.classify("db", p + "00000 LOG:  duration: 1500 ms  execute <unnamed>: SELECT $1::int")
        self.assertIn("SELECT $1::int", r["message"])
        # request errors are not shipped; server problems are
        self.assertIsNone(ls.classify("db", p + "42501 ERROR:  permission denied for table x"))
        self.assertIsNone(ls.classify("db", p + "P0001 ERROR:  Not allowed"))
        self.assertIsNone(ls.classify("db", p + "23505 ERROR:  duplicate key value violates unique constraint \"x\""))
        r = ls.classify("db", p + "57014 ERROR:  canceling statement due to statement timeout")
        self.assertEqual((r["severity"], r["context"]["sqlstate"]), (30, "57014"))
        self.assertEqual(ls.classify("db", p + "53100 ERROR:  could not extend file: No space left on device")["severity"], 40)
        self.assertEqual(ls.classify("db", p + "XX000 ERROR:  internal")["severity"], 40)
        r = ls.classify("db", p + "28P01 FATAL:  password authentication failed for user \"bob\"")
        self.assertEqual(r["severity"], 40)
        self.assertIn('user "bob"', r["message"])  # identifiers in double quotes are kept
        self.assertEqual(ls.classify("db", p + "XX000 PANIC:  could not write to file")["severity"], 50)
        self.assertEqual(ls.classify("db", p + "57P01 FATAL:  terminating connection due to administrator command")["severity"], 30)
        self.assertEqual(ls.classify("db", p + "57P03 FATAL:  the database system is shutting down")["severity"], 30)
        self.assertEqual(ls.classify("db", p + "01000 WARNING:  there is no transaction in progress")["severity"], 30)
        self.assertIsNone(ls.classify("db", "\tAND x = 1"))  # continuation lines
        r = ls.classify("db", "172.21.0.5 2026-12-12 13:00:00.123 UTC [123] 57014 authenticator@postgres ERROR:  canceling statement due to statement timeout")
        self.assertEqual(r["severity"], 30)
        self.assertEqual(ls.classify("functions", "function agent-ingest failed to start: SyntaxError")["severity"], 40)

    def test_generic_and_errors(self):
        self.assertEqual(ls.classify("caddy", '{"level":"error","msg":"tls failed"}')["severity"], 40)
        self.assertIsNone(ls.classify("caddy", '{"level":"info","msg":"ok"}'))
        self.assertEqual(ls.classify("other", "ERROR: x")["severity"], 40)
        self.assertIsNone(ls.classify("auth", "   "))
        self.assertIsNone(ls.classify("auth", "{not json"))

    def test_helpers(self):
        self.assertEqual(ls.strip_sql_literals("a = 'it''s' AND b IN (1, 2.5) AND c = -3 AND $1"), "a = ? AND b IN (?, ?) AND c = ? AND $1")
        self.assertEqual(ls.strip_query('GET /x?a=1&b=2 HTTP'), "GET /x HTTP")
        self.assertEqual(ls.service_module("Gate Way!"), "infra.gate-way")


class Batching(unittest.TestCase):
    def row(self, msg, module="infra.db"):
        return {"severity": 40, "module": module, "message": msg, "context": {}}

    def test_merge_and_cap(self):
        t = {"v": 1000.0}
        b = ls.Batcher(now=lambda: t["v"])
        b.add(self.row("isolate 1234abcd5678 failed"), "2026-12-12T13:00:00Z")
        b.add(self.row("isolate 99999999aaaa failed"), "2026-12-12T13:00:01Z")
        self.assertEqual(len(b.pending), 1)
        self.assertEqual(next(iter(b.pending.values()))["repeat"], 2)
        for i in range(ls.MAX_PER_MINUTE + 10):
            b.add(self.row(f"distinct {chr(97 + i % 26)}{chr(97 + i // 26 % 26)}{chr(97 + i // 676)}"), "t")
        self.assertEqual(b.dropped, 11)
        rows = []
        while b.pending or b.dropped:
            rows += b.take()
        self.assertEqual(rows[-1]["event"], "infra.logs_dropped")
        self.assertEqual(rows[-1]["context"]["dropped"], 11)
        t["v"] += 61
        b.add(self.row("after a minute"), "t")
        self.assertEqual(len(b.pending), 1)

    def test_put_back_keeps_order_and_counts(self):
        b = ls.Batcher(now=lambda: 0.0)
        b.add(self.row("a"), "t")
        b.add(self.row("b"), "t")
        b.dropped = 3
        sent = b.take()
        b.add(self.row("a"), "t")  # repeat while the send was failing
        b.put_back(sent)
        self.assertEqual([r["message"] for r in b.pending.values()], ["a", "b"])
        self.assertEqual(b.pending[ls.fingerprint("infra.db", "a")]["repeat"], 2)
        self.assertEqual(b.dropped, 3)


class Files(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()

    def make(self, cid, project, service):
        d = os.path.join(self.dir, cid)
        os.makedirs(d)
        with open(os.path.join(d, "config.v2.json"), "w") as f:
            json.dump({"Config": {"Labels": {"com.docker.compose.project": project, "com.docker.compose.service": service}}}, f)
        return os.path.join(d, f"{cid}-json.log")

    def write(self, path, lines, mode="a"):
        with open(path, mode) as f:
            for ln in lines:
                f.write(json.dumps({"log": ln + "\n", "stream": "stderr", "time": "2026-12-12T13:00:00.000000001Z"}) + "\n")

    def test_identity_and_discovery(self):
        me = "a" * 64
        self.make(me, "monisys", "logship")
        self.make("b" * 64, "monisys", "db")
        self.make("c" * 64, "other", "db")
        self.make("d" * 64, "monisys", "bootstrap")
        os.makedirs(os.path.join(self.dir, "not-a-container"))
        self.assertEqual(ls.own_identity(self.dir, "a" * 12), ("monisys", "logship"))
        self.assertEqual(ls.own_identity(self.dir, "zzz"), (None, None))
        found = ls.discover(self.dir, "monisys", "logship")
        self.assertEqual([(c.cid, c.service) for c in found], [("b" * 64, "db")])

    def test_tail_start_rotation_partial(self):
        path = self.make("e" * 64, "p", "db")
        self.write(path, ["old line"])
        c = ls.Container("e" * 64, "db", path)
        t = ls.Tail({})
        self.assertEqual(t.read(c, from_start=False), [])  # existing content skipped
        self.write(path, ["new 1", "new 2"])
        self.assertEqual([ln for _, ln in t.read(c, False)], ["new 1\n", "new 2\n"])
        with open(path, "a") as f:
            f.write('{"log":"half')  # partial line waits
        self.assertEqual(t.read(c, False), [])
        with open(path, "a") as f:
            f.write(' done\\n","time":"x"}\n')
        self.assertEqual([ln for _, ln in t.read(c, False)], ["half done\n"])
        self.write(path, ["after truncate"], mode="w")  # truncated (rotation)
        self.assertEqual([ln for _, ln in t.read(c, False)], ["after truncate\n"])
        t2 = ls.Tail({})
        self.assertEqual(len(t2.read(c, from_start=True)), 1)

    def test_offsets_roundtrip(self):
        p = os.path.join(self.dir, "offsets.json")
        self.assertIsNone(ls.load_offsets(p))
        ls.save_offsets(p, {"x": {"ino": 1, "pos": 2}})
        self.assertEqual(ls.load_offsets(p), {"x": {"ino": 1, "pos": 2}})
        with open(p, "w") as f:
            f.write("garbage")
        self.assertEqual(ls.load_offsets(p), {})


class Sending(unittest.TestCase):
    def serve(self, status):
        got = {}

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers["content-length"])
                got["body"] = json.loads(self.rfile.read(n))
                got["secret"] = self.headers["x-infra-log-secret"]
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *a):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.handle_request, daemon=True).start()
        return f"http://127.0.0.1:{srv.server_port}/", got, srv

    def test_ok_bad_and_down(self):
        url, got, srv = self.serve(200)
        self.assertEqual(ls.send([{"m": 1}], "s" * 40, url), (True, "HTTP 200"))
        self.assertEqual(got, {"body": {"rows": [{"m": 1}]}, "secret": "s" * 40})
        srv.server_close()
        url, _, srv = self.serve(400)
        self.assertEqual(ls.send([], "s" * 40, url), (True, "HTTP 400"))  # invalid rows: not retried
        srv.server_close()
        url, _, srv = self.serve(503)
        self.assertEqual(ls.send([], "s" * 40, url), (False, "HTTP 503"))
        srv.server_close()
        ok, why = ls.send([], "s" * 40, "http://127.0.0.1:1/", timeout=2)
        self.assertFalse(ok)


if __name__ == "__main__":
    unittest.main()
