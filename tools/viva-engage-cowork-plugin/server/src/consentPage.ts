import type { Request, Response } from "express";

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const first = (v: unknown): string | undefined => {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && x.length ? x.slice(0, 2000) : undefined;
};

function page(title: string, body: string, ok: boolean): string {
  const accent = ok ? "#107c10" : "#c50f1f";
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>
body{margin:0;font-family:"Segoe UI","Malgun Gothic",system-ui,sans-serif;background:#f5f5f5;color:#242424}
main{max-width:640px;margin:10vh auto;background:#fff;border-radius:8px;box-shadow:0 2px 8px rgba(0,0,0,.12);padding:32px;border-top:4px solid ${accent}}
h1{font-size:22px;margin:0 0 16px;color:${accent}}p,li{line-height:1.6}code,pre{background:#f0f0f0;border-radius:4px;padding:2px 6px;font-family:Consolas,monospace}
pre{padding:12px;white-space:pre-wrap;word-break:break-word}dt{font-weight:600;margin-top:8px}dd{margin:0}
</style></head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
}

/**
 * Landing page for the Entra /adminconsent redirect_uri. Entra returns admin_consent=True (no code),
 * which the Teams OAuth redirect cannot handle, so the consent URL points here instead.
 */
export function consentComplete(req: Request, res: Response) {
  const q = req.query;
  const error = first(q.error);
  const description = first(q.error_description);
  const tenant = first(q.tenant);
  const consented = first(q.admin_consent)?.toLowerCase() === "true";
  const tenantHtml = tenant ? `<dl><dt>테넌트</dt><dd><code>${escapeHtml(tenant)}</code></dd></dl>` : "";

  res.set({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });

  if (error) {
    res.status(400).send(
      page(
        "관리자 동의가 완료되지 않았습니다",
        `<dl><dt>오류</dt><dd><code>${escapeHtml(error)}</code></dd>${
          description ? `<dt>상세</dt><dd><pre>${escapeHtml(description)}</pre></dd>` : ""
        }</dl>${tenantHtml}
<p>해결 방법:</p><ul>
<li>동의 권한이 있는 역할(<b>애플리케이션 관리자</b>, <b>클라우드 애플리케이션 관리자</b> 이상)로 로그인했는지 확인하세요.</li>
<li><code>access_denied</code>: 동의 화면에서 취소했거나 권한이 없는 계정입니다. 다시 시도하세요.</li>
<li>Viva Engage(Yammer) 서비스가 테넌트에 프로비저닝되어 있는지 확인하세요.</li>
<li>문제가 계속되면 위 오류 내용을 플러그인 제공자에게 전달하세요.</li>
</ul>`,
        false,
      ),
    );
    return;
  }

  if (consented) {
    res.send(
      page(
        "관리자 동의가 완료되었습니다",
        `<p>이 창을 닫고 Cowork에서 플러그인을 연결하세요.</p>${tenantHtml}`,
        true,
      ),
    );
    return;
  }

  res.status(400).send(
    page(
      "동의 결과를 확인할 수 없습니다",
      `<p>이 페이지는 Entra 관리자 동의 후 자동으로 열리는 페이지입니다. 관리자 동의 URL을 다시 열어 진행하세요.</p>${tenantHtml}`,
      false,
    ),
  );
}
