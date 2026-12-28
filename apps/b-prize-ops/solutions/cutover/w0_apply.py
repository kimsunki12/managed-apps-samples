"""w0_mail_intake.py 를 CDX 토큰(pp_token.py)으로 실행한다. az 는 Contoso 테넌트라 쓰지 않는다.

사용:
  python -X utf8 w0_apply.py backup <저장경로>      현재 Dataverse 워크플로 정의를 저장
  python -X utf8 w0_apply.py run [w0 인자...]       w0_mail_intake.main() 실행
"""
import importlib.util, json, os, subprocess, sys

here = os.path.dirname(os.path.abspath(__file__))
w0_path = os.path.join(here, "..", "workflows", "w0_mail_intake.py")
spec = importlib.util.spec_from_file_location("w0", w0_path)
w0 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(w0)

_tok = None


def token():
    global _tok
    if _tok is None:
        _tok = subprocess.run([sys.executable, "-X", "utf8", os.path.join(here, "pp_token.py"), w0.DV + "/.default"],
                              capture_output=True, text=True, check=True).stdout.strip()
    return _tok


w0.token = token

if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "backup":
        s, r = w0.dv("GET", f"workflows?$select=workflowid,name,statecode,statuscode,modifiedon,clientdata"
                            f"&$filter=name eq '{w0.NAME}'")
        if s >= 300:
            raise SystemExit(f"GET {s} {r}")
        with open(sys.argv[2], "w", encoding="utf-8") as f:
            json.dump(r, f, ensure_ascii=False, indent=1)
        for x in r.get("value", []):
            cd = json.loads(x["clientdata"])
            p = cd["properties"]["definition"]["actions"]["메일_저장"]["inputs"]["parameters"]
            print(x["workflowid"], "state", x["statecode"], x["statuscode"], x["modifiedon"], "Mailbox=", p.get("item/Mailbox"))
    elif cmd == "run":
        sys.argv = [w0_path] + sys.argv[2:]
        w0.main()
