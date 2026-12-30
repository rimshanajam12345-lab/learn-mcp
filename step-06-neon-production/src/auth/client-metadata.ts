import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// The AI apps whose metadata documents this server reads. A client_id is a URL
// that a stranger sends us, so without this list anyone could make the Worker
// fetch any address they like.
const ALLOWED_HOSTS: ReadonlySet<string> = new Set(["claude.ai", "chatgpt.com"]);
const TIMEOUT_MS = 5000;

export function isAllowedMetadataUrl(value: string): boolean {
	if (!URL.canParse(value)) return false;
	const url = new URL(value);
	return url.protocol === "https:" && url.port === "" && !url.username && !url.password && ALLOWED_HOSTS.has(url.hostname);
}

/**
 * Fetches a client's metadata document (and ChatGPT's public keys) on Workers.
 *
 * Better Auth's own fetcher needs Node: it looks up the host's IP address and
 * pins it, which Workers cannot do. The fixed host list does that job here:
 * only two known public hosts are ever contacted. A redirect is handed back
 * unfollowed, and Better Auth then rejects it.
 */
export const fetchClientMetadata: ClientMetadataResourceFetch = async (input, init) => {
	const url = input instanceof Request ? input.url : String(input);
	const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
	if (!isAllowedMetadataUrl(url)) throw new Error("Client metadata host is not allowed");
	if (method !== "GET" && method !== "HEAD") throw new Error("Client metadata may only be read with GET or HEAD");

	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	return fetch(url, {
		method,
		headers: init?.headers,
		redirect: "manual",
		signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
	});
};
