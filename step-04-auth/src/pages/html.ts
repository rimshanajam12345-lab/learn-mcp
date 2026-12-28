/** Text that is safe to put in HTML. Names and addresses come from strangers, so every value goes through here. */
export function escapeHtml(value: string): string {
	const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
	return value.replace(/[&<>"']/g, (char) => entities[char]!);
}

export const SCRIPT_PATH = "/auth-pages.js";
export const STYLE_PATH = "/auth-pages.css";

// The browser may run only our own script and style files, may call only this
// server, and may not show the page inside another site (which could trick
// someone into clicking Allow). Forms are never submitted: the script sends the
// data and then opens the next address. That matters, because form-action would
// block the final redirect back to Claude or ChatGPT in Chrome.
const PAGE_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"content-security-policy":
		"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
	"x-frame-options": "DENY",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer", // the address holds the signed sign-in request
	"cache-control": "no-store",
};

/** A full page. `body` must already be escaped. */
export function page(title: string, body: string, status = 200): Response {
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${STYLE_PATH}">
<script src="${SCRIPT_PATH}" defer></script>
</head>
<body><main>
<h1>${escapeHtml(title)}</h1>
${body}
<p id="message" role="alert"></p>
</main></body>
</html>`;
	return new Response(html, { status, headers: PAGE_HEADERS });
}
