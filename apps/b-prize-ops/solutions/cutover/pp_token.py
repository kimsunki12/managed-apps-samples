"""ms CLI 인증 캐시(DPAPI)에서 CDX refresh token을 꺼내 지정 scope의 access token을 stdout으로만 내보낸다."""
import ctypes, ctypes.wintypes as wt, json, os, sys, urllib.parse, urllib.request

TENANT = "<TENANT_ID_CDX>"
HOME = "<ID_092>." + TENANT
CLIENT = "<TENANT_ID_1>"
scope = sys.argv[1] if len(sys.argv) > 1 else "https://api.powerplatform.com/.default"


class BLOB(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def unprotect(data: bytes) -> bytes:
    src = BLOB(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    dst = BLOB()
    if not ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(src), None, None, None, None, 0, ctypes.byref(dst)):
        raise SystemExit("DPAPI 해제 실패")
    out = ctypes.string_at(dst.pbData, dst.cbData)
    ctypes.windll.kernel32.LocalFree(dst.pbData)
    return out


raw = open(os.path.expanduser(r"~\.ms-cli\cache\auth\msal_cache.json"), "rb").read()
cache = json.loads(unprotect(raw).decode("utf-8"))
rts = [v for v in cache.get("RefreshToken", {}).values() if v.get("home_account_id") == HOME]
if not rts:
    raise SystemExit("CDX refresh token 없음")
body = urllib.parse.urlencode({
    "client_id": CLIENT, "grant_type": "refresh_token", "refresh_token": rts[0]["secret"], "scope": scope + " offline_access",
}).encode()
req = urllib.request.Request(f"https://login.microsoftonline.com/{TENANT}/oauth2/v2.0/token", data=body)
try:
    tok = json.load(urllib.request.urlopen(req))
except urllib.error.HTTPError as e:
    raise SystemExit("토큰 교환 실패: " + json.load(e).get("error_description", "")[:200])
sys.stdout.write(tok["access_token"])
