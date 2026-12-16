import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	absolutizeLinksInMarkdown,
	buildDevtoDraftPayload,
	buildDevtoPublishPayload,
	buildGithubRunUrl,
	buildPublishOneSummary,
	classifyDevtoError,
	composeDevtoCombinedBody,
	type DevtoArticle,
	type DevtoCombinedDraft,
	decideReconcileAction,
	fetchLatestDevtoArticles,
	isDevtoPublished,
	isLinkedInAutoPostEnabled,
	listAllDevtoArticles,
	normalizeCanonicalUrl,
	type PreparedPost,
	parseDevtoArticle,
	parsePlatforms,
	parsePublishOneArgs,
	publishOneExitCode,
	resolveDevtoCombinedDraft,
	runPublishOne,
	selectExistingDevtoArticle,
	verifyPublishedArticle,
} from "../scripts/post-to-dev";

type FakeRequest = { url: string; init?: RequestInit };

function fakeResponse(body: unknown, status = 200): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: async () => body,
		text: async () => JSON.stringify(body),
	} as unknown as Response;
}

function makeFetch(
	routes: {
		match: (url: string, init?: RequestInit) => boolean;
		respond: (url: string, init?: RequestInit) => Response;
	}[],
) {
	const calls: FakeRequest[] = [];
	const fetchFn = async (
		url: string,
		init?: RequestInit,
	): Promise<Response> => {
		calls.push({ url, init });
		const route = routes.find((candidate) => candidate.match(url, init));
		if (!route) return fakeResponse({ error: "no route" }, 599);
		return route.respond(url, init);
	};
	return { fetchFn, calls, routes };
}

function article(
	overrides: Partial<DevtoArticle> & { id: number },
): DevtoArticle {
	return { published: false, ...overrides };
}

function listPageRouter(pages: DevtoArticle[][]) {
	return makeFetch([
		{
			match: (url) => url.includes("/api/articles/me/all"),
			respond: (url) => {
				const page = Number(new URL(url).searchParams.get("page") || "1");
				return fakeResponse(pages[page - 1] ?? []);
			},
		},
	]);
}

const basePost: PreparedPost = {
	slug: "2026-06-01-1",
	postKey: "2026-06-01-1",
	filePath: "src/posts/archright/2026-06-01-1.md",
	title: "Publish One Test Post",
	description: "excerpt",
	linkedInIntro: "intro",
	canonicalUrl: "https://wintrover.github.io/post/publish-one-test/",
	tags: ["testing"],
	bodyMarkdown: "# Hello publish one",
	firstImageUrl: null,
};

const CANONICAL = "https://wintrover.github.io/post/publish-one-test/";

function writeTempPost(dir: string): string {
	const postPath = path.join(dir, "2026-06-01-1.md");
	fs.writeFileSync(
		postPath,
		[
			"---",
			'title: "Publish One Test Post"',
			"description: excerpt",
			"tags: testing",
			`canonical_url: ${CANONICAL}`,
			"---",
			"",
			"# Hello publish one",
			"",
			"[Evidence](/evidence/p0d2g/README.md)",
			"",
		].join("\n"),
		"utf-8",
	);
	return postPath;
}

function withTempDir(): { dir: string; dispose: () => void } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "publish-one-test-"));
	return {
		dir,
		dispose: () => fs.rmSync(dir, { recursive: true, force: true }),
	};
}

function articleApiRoutes(options: {
	existing?: DevtoArticle[];
	createdDraftId?: number;
	published?: boolean;
	verifyStatus?: number;
	latestFeed?: unknown;
	latestStatus?: number;
}) {
	const slug = "publish-one-test";
	const articles = [...(options.existing ?? [])];
	const verifyBody = {
		id: options.createdDraftId ?? 7,
		slug,
		url: `https://dev.to/wintrover/${slug}`,
		published: options.published ?? true,
		canonical_url: CANONICAL,
	};
	return makeFetch([
		{
			match: (url) => url.includes("/api/articles/me/all"),
			respond: (url) => {
				const page = Number(new URL(url).searchParams.get("page") || "1");
				return fakeResponse(page === 1 ? articles : []);
			},
		},
		{
			match: (url, init) =>
				url.endsWith("/api/articles") && (init?.method ?? "GET") === "POST",
			respond: () => {
				const draft = article({
					id: options.createdDraftId ?? 501,
					slug,
					url: `https://dev.to/wintrover/${slug}`,
					published: false,
					canonical_url: CANONICAL,
				});
				articles.push(draft);
				return fakeResponse(draft);
			},
		},
		{
			match: (url, init) =>
				url.includes("/api/articles/") && (init?.method ?? "") === "PUT",
			respond: (url) =>
				fakeResponse({
					id: Number(url.split("/api/articles/")[1]) || 501,
					slug,
					url: `https://dev.to/wintrover/${slug}`,
					published: options.published ?? true,
					canonical_url: CANONICAL,
				}),
		},
		{
			match: (url) =>
				url.includes(`/api/articles/wintrover/${slug}`) &&
				!url.includes("/me/"),
			respond: () => fakeResponse(verifyBody, options.verifyStatus ?? 200),
		},
		{
			match: (url) => url.includes("/api/articles/latest"),
			respond: () =>
				fakeResponse(options.latestFeed ?? [], options.latestStatus ?? 200),
		},
	]);
}

async function runInTmp(
	fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
	overrides: Partial<Parameters<typeof runPublishOne>[0]> = {},
) {
	const tmp = withTempDir();
	try {
		const postPath = writeTempPost(tmp.dir);
		const resultPath = path.join(tmp.dir, "publish-result.json");
		const result = await runPublishOne({
			postPath,
			platform: "devto",
			dryRun: false,
			draftOnly: false,
			failInjection: "none",
			apiKey: "test-key",
			publicBaseUrl: "https://wintrover.github.io/",
			resultPath,
			fetchFn,
			sleepFn: async () => {},
			...overrides,
		});
		return {
			result,
			resultPath,
			persisted: JSON.parse(fs.readFileSync(resultPath, "utf-8")) as Record<
				string,
				unknown
			>,
		};
	} finally {
		tmp.dispose();
	}
}

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("normalizeCanonicalUrl", () => {
	test("https 화이트리스트, 호스트 소문화, 기본 포트 제거를 적용한다", () => {
		expect(normalizeCanonicalUrl("https://Example.com:443/post/a/")).toBe(
			"https://example.com/post/a/",
		);
		expect(normalizeCanonicalUrl("http://example.com/post/a")).toBe(
			"https://example.com/post/a/",
		);
		expect(normalizeCanonicalUrl("http://EXAMPLE.com:80/")).toBe(
			"https://example.com/",
		);
	});

	test("trailing slash를 단일 슬래시로 정규화한다", () => {
		expect(normalizeCanonicalUrl("https://example.com")).toBe(
			"https://example.com/",
		);
		expect(normalizeCanonicalUrl("https://example.com/")).toBe(
			"https://example.com/",
		);
		expect(normalizeCanonicalUrl("https://example.com///post/a///")).toBe(
			"https://example.com/post/a/",
		);
	});

	test("query와 hash를 제거한다", () => {
		expect(
			normalizeCanonicalUrl("https://example.com/post/a/?utm=x#frag"),
		).toBe("https://example.com/post/a/");
	});

	test("빈 값과 파싱 불가 입력을 안전하게 처리한다", () => {
		expect(normalizeCanonicalUrl("")).toBe("");
		expect(normalizeCanonicalUrl("   ")).toBe("");
		expect(normalizeCanonicalUrl("https://not a url")).toBe(
			"https://not a url",
		);
		expect(normalizeCanonicalUrl("example.com/post/a")).toBe(
			"https://example.com/post/a/",
		);
	});
});

describe("selectExistingDevtoArticle", () => {
	test("canonical 매칭으로 none/one/ambiguous를 판별한다", () => {
		const a = article({
			id: 1,
			title: "A",
			canonical_url: "https://wintrover.github.io/post/a/",
		});
		const b = article({
			id: 2,
			title: "A",
			canonical_url: "https://wintrover.github.io/post/a",
		});
		expect(selectExistingDevtoArticle([], CANONICAL)).toEqual({ kind: "none" });
		expect(
			selectExistingDevtoArticle(
				[
					article({
						id: 3,
						title: "Other",
						canonical_url: "https://x.dev/other/",
					}),
					a,
				],
				"https://wintrover.github.io/post/a",
			),
		).toEqual({ kind: "one", article: a });
		const selection = selectExistingDevtoArticle(
			[a, b],
			"https://wintrover.github.io/post/a/",
		);
		expect(selection.kind).toBe("ambiguous");
		if (selection.kind === "ambiguous") {
			expect(selection.articles.map((item) => item.id)).toEqual([1, 2]);
		}
	});

	test("canonical이 빈 경우 정규화된 제목으로 폴백 매칭한다", () => {
		const draft = article({ id: 9, title: "Publish  ONE   test post" });
		expect(
			selectExistingDevtoArticle([draft], "", "publish one TEST Post"),
		).toEqual({ kind: "one", article: draft });
		expect(selectExistingDevtoArticle([draft], "", "different title")).toEqual({
			kind: "none",
		});
		expect(selectExistingDevtoArticle([draft], "", "")).toEqual({
			kind: "none",
		});
	});

	test("canonical이 달라도 같은 제목의 draft는 slug 변경으로 보고 매칭한다", () => {
		const renamed = article({
			id: 5,
			title: "Publish One Test Post",
			canonical_url: "https://wintrover.github.io/post/other/",
		});
		expect(
			selectExistingDevtoArticle([renamed], CANONICAL, "Publish One Test Post"),
		).toEqual({
			kind: "one",
			article: renamed,
		});
	});

	test("canonical이 다르고 공개된 글은 제목이 같아도 매칭하지 않는다", () => {
		const published = article({
			id: 6,
			title: "Publish One Test Post",
			canonical_url: "https://wintrover.github.io/post/other/",
			published: true,
		});
		expect(
			selectExistingDevtoArticle(
				[published],
				CANONICAL,
				"Publish One Test Post",
			),
		).toEqual({
			kind: "none",
		});
	});
});

describe("decideReconcileAction", () => {
	test("fake API 목록의 단일 draft canonical 매칭은 adopt_draft 결정이다", async () => {
		const { fetchFn } = listPageRouter([
			[
				article({
					id: 10,
					title: "Other",
					published: true,
					canonical_url: "https://wintrover.github.io/post/other/",
				}),
			],
			[
				article({
					id: 11,
					title: "Publish One Test Post",
					published: false,
					canonical_url: CANONICAL,
				}),
			],
			[],
		]);
		const articles = await listAllDevtoArticles("key", {
			fetchFn,
			sleepFn: async () => {},
		});
		const selection = selectExistingDevtoArticle(articles, CANONICAL);
		const action = decideReconcileAction(selection);
		expect(action).toBe("adopt_draft");
		expect(action).not.toBe("create_draft");
	});

	test("결정 매핑을 적용한다", () => {
		expect(decideReconcileAction({ kind: "none" })).toBe("create_draft");
		expect(
			decideReconcileAction({
				kind: "one",
				article: article({ id: 1, published: true }),
			}),
		).toBe("already_published");
		expect(
			decideReconcileAction({
				kind: "one",
				article: article({ id: 1, published: false }),
			}),
		).toBe("adopt_draft");
		expect(
			decideReconcileAction({
				kind: "ambiguous",
				articles: [article({ id: 1 }), article({ id: 2 })],
			}),
		).toBe("ambiguous");
	});

	test("인증 목록의 draft 재판정은 published 플래그만 본다(published_at이 있어도 draft로 입양한다)", () => {
		expect(
			decideReconcileAction({
				kind: "one",
				article: article({
					id: 3,
					published: false,
					published_at: "2026-06-01T00:00:00Z",
				}),
			}),
		).toBe("adopt_draft");
	});
});

describe("classifyDevtoError", () => {
	test("4xx(408, 429 제외)는 failed로 분류한다", () => {
		expect(classifyDevtoError(400, "bad request")).toBe("failed");
		expect(classifyDevtoError(401, "unauthorized")).toBe("failed");
		expect(classifyDevtoError(404, "not found")).toBe("failed");
		expect(classifyDevtoError(422, "validation")).toBe("failed");
	});

	test("408, 429, 5xx, 네트워크/타임아웃은 unknown으로 분류한다", () => {
		expect(classifyDevtoError(408, "timeout")).toBe("unknown");
		expect(classifyDevtoError(429, "rate limited")).toBe("unknown");
		expect(classifyDevtoError(500, "server error")).toBe("unknown");
		expect(classifyDevtoError(503, "unavailable")).toBe("unknown");
		expect(classifyDevtoError(0, "")).toBe("unknown");
		expect(classifyDevtoError(0, "fetch failed: network error")).toBe(
			"unknown",
		);
		expect(classifyDevtoError(200, "unexpected")).toBe("unknown");
	});
});

describe("payload builders", () => {
	test("draft payload는 published:false와 정규화된 canonical을 담는다", () => {
		const payload = buildDevtoDraftPayload(
			basePost,
			"https://wintrover.github.io/post/publish-one-test/?x=1",
		);
		expect(payload.article.published).toBe(false);
		expect(payload.article.canonical_url).toBe(CANONICAL);
		expect(payload.article.title).toBe(basePost.title);
		expect(payload.article.body_markdown).toBe(basePost.bodyMarkdown);
		expect(payload.article.tags).toEqual(["testing"]);
		expect(payload.article.cover_image).toBeUndefined();
	});

	test("publish payload는 published:true만 담는다", () => {
		const payload = buildDevtoPublishPayload();
		expect(payload).toEqual({ article: { published: true } });
		expect(Object.keys(payload.article)).toEqual(["published"]);
	});
});

describe("parseDevtoArticle", () => {
	test("unknown 입력을 타입 가드로 걸러낸다", () => {
		expect(parseDevtoArticle(null)).toBeNull();
		expect(parseDevtoArticle("article")).toBeNull();
		expect(parseDevtoArticle({ id: "1" })).toBeNull();
		const parsed = parseDevtoArticle({
			id: 3,
			title: "T",
			published: true,
			canonical_url: CANONICAL,
			extra: "ignored",
		});
		expect(parsed).toEqual({
			id: 3,
			title: "T",
			published: true,
			canonical_url: CANONICAL,
		});
	});
});

describe("listAllDevtoArticles", () => {
	test("빈 페이지까지 페이지네이션하고 요청 사이 350ms 이상 스로틀한다", async () => {
		const { fetchFn, calls } = listPageRouter([
			[article({ id: 1 }), article({ id: 2 })],
			[article({ id: 3 })],
			[],
		]);
		const sleeps: number[] = [];
		const articles = await listAllDevtoArticles("key", {
			fetchFn,
			sleepFn: async (ms) => {
				sleeps.push(ms);
			},
		});
		expect(articles.map((item) => item.id)).toEqual([1, 2, 3]);
		expect(calls.map((call) => call.url)).toEqual([
			"https://dev.to/api/articles/me/all?per_page=1000&page=1",
			"https://dev.to/api/articles/me/all?per_page=1000&page=2",
			"https://dev.to/api/articles/me/all?per_page=1000&page=3",
		]);
		expect(sleeps).toEqual([350, 350]);
	});

	test("페이지 요청 실패는 에러로 처리한다", async () => {
		const { fetchFn } = makeFetch([
			{
				match: (url) => url.includes("/api/articles/me/all"),
				respond: () => fakeResponse({ error: "boom" }, 500),
			},
		]);
		await expect(
			listAllDevtoArticles("key", { fetchFn, sleepFn: async () => {} }),
		).rejects.toThrow("page 1 (500)");
	});

	test("네트워크 예외도 에러로 처리한다", async () => {
		const fetchFn = async () => {
			throw new Error("econnreset");
		};
		await expect(
			listAllDevtoArticles("key", { fetchFn, sleepFn: async () => {} }),
		).rejects.toThrow("econnreset");
	});
});

describe("isDevtoPublished", () => {
	test("published:true면 발행으로 판정한다", () => {
		expect(isDevtoPublished(article({ id: 1, published: true }))).toBe(true);
	});

	test("published 필드가 없어도 유효한 published_at이 있으면 발행으로 판정한다", () => {
		const publicArticle = article({ id: 2 });
		delete (publicArticle as { published?: boolean }).published;
		publicArticle.published_at = "2026-06-01T00:00:00Z";
		expect(publicArticle.published).toBeUndefined();
		expect(isDevtoPublished(publicArticle)).toBe(true);
	});

	test("published_at이 비어 있거나 유효하지 않으면 미발행으로 판정한다", () => {
		expect(isDevtoPublished(article({ id: 3, published_at: "" }))).toBe(false);
		expect(isDevtoPublished(article({ id: 4, published_at: "   " }))).toBe(
			false,
		);
		expect(
			isDevtoPublished(article({ id: 5, published_at: "not-a-timestamp" })),
		).toBe(false);
	});

	test("temp-slug 게시물은 published:true여도 미발행으로 판정한다", () => {
		expect(
			isDevtoPublished(
				article({
					id: 6,
					published: true,
					published_at: "2026-06-01T00:00:00Z",
					slug: "abc123-temp-slug-987654",
				}),
			),
		).toBe(false);
	});

	test("published도 published_at도 없으면 미발행으로 판정한다", () => {
		expect(isDevtoPublished(article({ id: 7 }))).toBe(false);
	});
});

describe("fetchLatestDevtoArticles", () => {
	test("latest 피드를 1회 호출로 파싱하고 invalid 항목은 걸러낸다", async () => {
		const { fetchFn, calls } = makeFetch([
			{
				match: (url) => url.includes("/api/articles/latest"),
				respond: () =>
					fakeResponse([
						{
							id: 1,
							published_at: "2026-06-01T00:00:00Z",
							canonical_url: CANONICAL,
						},
						{ id: "bad" },
					]),
			},
		]);
		const articles = await fetchLatestDevtoArticles({ fetchFn });
		expect(articles).toEqual([
			{
				id: 1,
				published_at: "2026-06-01T00:00:00Z",
				canonical_url: CANONICAL,
			},
		]);
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe(
			"https://dev.to/api/articles/latest?per_page=1000",
		);
	});

	test("배열이 아니면 빈 배열을 반환한다", async () => {
		const { fetchFn } = makeFetch([
			{
				match: (url) => url.includes("/api/articles/latest"),
				respond: () => fakeResponse({ error: "nope" }),
			},
		]);
		expect(await fetchLatestDevtoArticles({ fetchFn })).toEqual([]);
	});

	test("HTTP 오류와 네트워크 오류, JSON 파싱 오류는 예외로 처리한다", async () => {
		const httpError = makeFetch([
			{
				match: (url) => url.includes("/api/articles/latest"),
				respond: () => fakeResponse({ error: "boom" }, 503),
			},
		]);
		await expect(
			fetchLatestDevtoArticles({ fetchFn: httpError.fetchFn }),
		).rejects.toThrow("(503)");

		const throwing = async () => {
			throw new Error("econnreset");
		};
		await expect(
			fetchLatestDevtoArticles({ fetchFn: throwing }),
		).rejects.toThrow("latest articles request failed");

		const badJson = makeFetch([
			{
				match: (url) => url.includes("/api/articles/latest"),
				respond: () =>
					({
						ok: true,
						status: 200,
						json: async () => {
							throw new Error("bad json");
						},
					}) as unknown as Response,
			},
		]);
		await expect(
			fetchLatestDevtoArticles({ fetchFn: badJson.fetchFn }),
		).rejects.toThrow("not valid JSON");
	});
});

describe("verifyPublishedArticle", () => {
	const PUBLISHED_AT = "2026-06-01T00:00:00Z";

	function verifyRoutes(options: {
		showStatus?: number;
		showBody?: unknown;
		latestStatus?: number;
		latestBody?: unknown;
		latestThrow?: boolean;
	}) {
		return makeFetch([
			{
				match: (url) => url.includes("/api/articles/latest"),
				respond: () => {
					if (options.latestThrow) throw new Error("latest network down");
					return fakeResponse(
						options.latestBody ?? [],
						options.latestStatus ?? 200,
					);
				},
			},
			{
				match: (url) => url.includes("/api/articles/wintrover/"),
				respond: () =>
					fakeResponse(
						options.showBody ?? { error: "not found" },
						options.showStatus ?? 404,
					),
			},
		]);
	}

	test("공개 응답에 published 필드가 없어도 published_at으로 검증에 성공한다", async () => {
		const { fetchFn, calls } = verifyRoutes({
			showStatus: 200,
			showBody: {
				id: 501,
				slug: "publish-one-test",
				published_at: PUBLISHED_AT,
				canonical_url: CANONICAL,
			},
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 3, fetchFn, sleepFn: async () => {} },
		);
		expect(verification.verified).toBe(true);
		expect(verification.attempts).toBe(1);
		expect(verification.observedPublished).toBe(true);
		expect(verification.canonicalMatched).toBe(true);
		expect(verification.fallbackUsed).toBe(false);
		expect(verification.ambiguous).toBe(false);
		expect(verification.article?.id).toBe(501);
		expect(calls).toHaveLength(1);
	});

	test("canonical이 다르면 published_at이 있어도 검증에 실패한다", async () => {
		const { fetchFn } = verifyRoutes({
			showStatus: 200,
			showBody: {
				id: 501,
				slug: "publish-one-test",
				published_at: PUBLISHED_AT,
				canonical_url: "https://example.com/other/",
			},
			latestBody: [
				{
					id: 501,
					published_at: PUBLISHED_AT,
					canonical_url: "https://example.com/other/",
				},
			],
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 2, fetchFn, sleepFn: async () => {}, articleId: 501 },
		);
		expect(verification.verified).toBe(false);
		expect(verification.canonicalMatched).toBe(false);
		expect(verification.fallbackUsed).toBe(false);
		expect(verification.ambiguous).toBe(false);
	});

	test("temp-slug 게시물은 재시도와 폴백 끝에도 발행으로 검증하지 않는다", async () => {
		const { fetchFn, calls } = verifyRoutes({
			showStatus: 200,
			showBody: {
				id: 501,
				slug: "abc-temp-slug-123",
				published: true,
				canonical_url: CANONICAL,
			},
			latestBody: [
				{
					id: 501,
					slug: "abc-temp-slug-123",
					published_at: PUBLISHED_AT,
					canonical_url: CANONICAL,
				},
			],
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 2, fetchFn, sleepFn: async () => {}, articleId: 501 },
		);
		expect(verification.verified).toBe(false);
		expect(verification.observedPublished).toBe(false);
		expect(verification.ambiguous).toBe(false);
		expect(
			calls.filter((call) => call.url.includes("/api/articles/wintrover/")),
		).toHaveLength(2);
		expect(
			calls.filter((call) => call.url.includes("/api/articles/latest")),
		).toHaveLength(1);
	});

	test("show 404면 latest 피드 폴백으로 1회 검증한다", async () => {
		const { fetchFn, calls } = verifyRoutes({
			showStatus: 404,
			latestBody: [
				{
					id: 501,
					slug: "publish-one-test",
					published_at: PUBLISHED_AT,
					canonical_url: CANONICAL,
					url: "https://dev.to/wintrover/publish-one-test",
				},
			],
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 2, fetchFn, sleepFn: async () => {}, articleId: 501 },
		);
		expect(verification.verified).toBe(true);
		expect(verification.fallbackUsed).toBe(true);
		expect(verification.observedPublished).toBe(true);
		expect(verification.canonicalMatched).toBe(true);
		expect(verification.article?.id).toBe(501);
		expect(verification.ambiguous).toBe(false);
		expect(
			calls.filter((call) => call.url.includes("/api/articles/latest")),
		).toHaveLength(1);
	});

	test("latest 피드에 같은 canonical 후보가 복수면 ambiguous로 실패한다", async () => {
		const { fetchFn } = verifyRoutes({
			showStatus: 404,
			latestBody: [
				{ id: 1, published_at: PUBLISHED_AT, canonical_url: CANONICAL },
				{ id: 2, published_at: PUBLISHED_AT, canonical_url: CANONICAL },
			],
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 1, fetchFn, sleepFn: async () => {} },
		);
		expect(verification.verified).toBe(false);
		expect(verification.ambiguous).toBe(true);
		expect(verification.fallbackUsed).toBe(false);
	});

	test("latest 피드 네트워크 실패는 예외를 전파하지 않고 미검증으로 유지한다", async () => {
		const { fetchFn } = verifyRoutes({
			showStatus: 404,
			latestThrow: true,
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 1, fetchFn, sleepFn: async () => {}, articleId: 501 },
		);
		expect(verification.verified).toBe(false);
		expect(verification.ambiguous).toBe(false);
	});

	test("latest 피드의 draft(published:false)는 false positive가 없다", async () => {
		const { fetchFn } = verifyRoutes({
			showStatus: 404,
			latestBody: [{ id: 501, published: false, canonical_url: CANONICAL }],
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 1, fetchFn, sleepFn: async () => {}, articleId: 501 },
		);
		expect(verification.verified).toBe(false);
		expect(verification.observedPublished).toBeNull();
		expect(verification.ambiguous).toBe(false);
	});

	test("latest 피드가 5xx면 검증 실패를 유지한다", async () => {
		const { fetchFn } = verifyRoutes({
			showStatus: 404,
			latestStatus: 500,
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 1, fetchFn, sleepFn: async () => {} },
		);
		expect(verification.verified).toBe(false);
		expect(verification.fallbackUsed).toBe(false);
	});

	test("canonical과 id가 모두 없으면 폴백 호출 없이 실패한다", async () => {
		const { fetchFn, calls } = verifyRoutes({ showStatus: 404 });
		const verification = await verifyPublishedArticle("publish-one-test", "", {
			attempts: 1,
			fetchFn,
			sleepFn: async () => {},
		});
		expect(verification.verified).toBe(false);
		expect(
			calls.filter((call) => call.url.includes("/api/articles/latest")),
		).toHaveLength(0);
	});

	test("latest 피드에서 id만 매칭되고 canonical이 다르면 검증하지 않는다", async () => {
		const { fetchFn } = verifyRoutes({
			showStatus: 404,
			latestBody: [
				{
					id: 501,
					published_at: PUBLISHED_AT,
					canonical_url: "https://example.com/other/",
				},
			],
		});
		const verification = await verifyPublishedArticle(
			"publish-one-test",
			CANONICAL,
			{ attempts: 1, fetchFn, sleepFn: async () => {}, articleId: 501 },
		);
		expect(verification.verified).toBe(false);
		expect(verification.canonicalMatched).toBeNull();
		expect(verification.ambiguous).toBe(false);
	});
});

describe("parsePublishOneArgs", () => {
	test("정상 인자를 파싱한다", () => {
		expect(
			parsePublishOneArgs([
				"--publish-one",
				"src/posts/archright/2026-05-04-6.md",
				"--platform",
				"devto",
				"--dry-run",
			]),
		).toEqual({
			postPath: "src/posts/archright/2026-05-04-6.md",
			platform: "devto",
			dryRun: true,
			failInjection: "none",
		});
		expect(
			parsePublishOneArgs([
				"--fail-injection",
				"post_response_loss",
				"--publish-one",
				"a.md",
				"--platform",
				"DEVTO",
			]).failInjection,
		).toBe("post_response_loss");
	});

	test("잘못된 인자는 거부한다", () => {
		expect(() => parsePublishOneArgs(["--platform", "devto"])).toThrow(
			"--publish-one requires",
		);
		expect(() => parsePublishOneArgs(["--publish-one", "a.md"])).toThrow(
			"--platform must be devto",
		);
		expect(() =>
			parsePublishOneArgs(["--publish-one", "a.md", "--platform", "linkedin"]),
		).toThrow("--platform must be devto");
		expect(() =>
			parsePublishOneArgs([
				"--publish-one",
				"a.md",
				"--platform",
				"devto",
				"--fail-injection",
				"chaos",
			]),
		).toThrow("Invalid --fail-injection value");
		expect(() =>
			parsePublishOneArgs([
				"--publish-one",
				"a.md",
				"--platform",
				"devto",
				"--wat",
			]),
		).toThrow("Unknown publish-one argument");
	});
});

describe("absolutizeLinksInMarkdown", () => {
	test("루트 상대 링크는 공개 기본 URL로 절대화한다", () => {
		expect(
			absolutizeLinksInMarkdown(
				"[Evidence](/evidence/p0d2g/README.md)",
				"https://wintrover.github.io/",
			),
		).toBe("[Evidence](https://wintrover.github.io/evidence/p0d2g/README.md)");
	});

	test("제목(title)을 가진 링크도 대상만 절대화한다", () => {
		expect(
			absolutizeLinksInMarkdown(
				'[Evidence](/evidence/p0d2g/README.md "Snapshot")',
				"https://wintrover.github.io/",
			),
		).toBe(
			'[Evidence](https://wintrover.github.io/evidence/p0d2g/README.md "Snapshot")',
		);
	});

	test("앵커·절대 URL·프로토콜 상대·문서 상대·빈 링크는 그대로 둔다", () => {
		const markdown = [
			"[Anchor](#section)",
			"[Absolute](https://example.com/x)",
			"[Mail](mailto:someone@example.com)",
			"[ProtocolRelative](//example.com/x)",
			"[DocRelative](./local.md)",
			"[ParentRelative](../up/local.md)",
			"[Bare](local.md)",
			"[Empty]()",
		].join("\n");
		expect(
			absolutizeLinksInMarkdown(markdown, "https://wintrover.github.io/"),
		).toBe(markdown);
	});

	test("이미지 문법은 링크 변환 대상에서 제외한다", () => {
		const markdown = "![alt](/images/a.png)";
		expect(
			absolutizeLinksInMarkdown(markdown, "https://wintrover.github.io/"),
		).toBe(markdown);
	});

	test("PBT: 루트 상대 경로는 항상 절대 URL이 되고 루트 상대 링크가 남지 않는다", () => {
		const segment = fc.constantFrom("a", "b", "evidence", "p0d2g", "post");
		const file = fc
			.string({
				unit: fc.constantFrom(
					..."abcdefghijklmnopqrstuvwxyz0123456789_-".split(""),
				),
				minLength: 1,
				maxLength: 24,
			})
			.map((s) => `${s}.md`);
		fc.assert(
			fc.property(
				fc.array(segment, { minLength: 1, maxLength: 5 }),
				file,
				(segments, f) => {
					const sitePath = `/${segments.join("/")}/${f}`;
					const out = absolutizeLinksInMarkdown(
						`[Evidence](${sitePath})`,
						"https://wintrover.github.io/",
					);
					expect(out).toBe(
						`[Evidence](https://wintrover.github.io${sitePath})`,
					);
					expect(/\]\(\s*\/(?!\/)/.test(out)).toBe(false);
				},
			),
		);
	});

	test("PBT: 루트 상태가 아닌 대상은 어떤 입력이든 그대로 둔다", () => {
		const target = fc
			.string({
				unit: fc.constantFrom(..."abcxyz0123456789-._~:/#".split("")),
				minLength: 1,
				maxLength: 24,
			})
			.filter((s) => !s.startsWith("/") || s.startsWith("//"));
		fc.assert(
			fc.property(target, (t) => {
				const markdown = `[Link](${t})`;
				expect(
					absolutizeLinksInMarkdown(markdown, "https://wintrover.github.io/"),
				).toBe(markdown);
			}),
		);
	});
});

describe("runPublishOne (fake API)", () => {
	test("기존 게시물이 published:true면 already_published로 종료하고 쓰기 요청이 없다", async () => {
		const { fetchFn, calls } = articleApiRoutes({
			existing: [article({ id: 7, published: true, canonical_url: CANONICAL })],
		});
		const { result } = await runInTmp(fetchFn);
		expect(result.state).toBe("already_published");
		expect(result.method).toBe("already_published");
		expect(result.id).toBe(7);
		expect(result.observedPublished).toBe(true);
		expect(result.attempts).toBe(0);
		expect(publishOneExitCode(result)).toBe(0);
		expect(calls).toHaveLength(2);
	});

	test("canonical 매칭 draft는 본문을 PUT 재동기화한 뒤 발행까지 완료한다", async () => {
		const { fetchFn, calls } = articleApiRoutes({
			existing: [
				article({ id: 42, published: false, canonical_url: CANONICAL }),
			],
			createdDraftId: 42,
		});
		const { result, persisted } = await runInTmp(fetchFn);
		expect(result.state).toBe("published_verified");
		expect(result.method).toBe("adopted_draft");
		expect(result.draftId).toBe(42);
		expect(result.id).toBe(42);
		expect(result.attempts).toBe(2);
		expect(result.observedPublished).toBe(true);
		expect(publishOneExitCode(result)).toBe(0);
		expect(calls.filter((call) => call.init?.method === "POST")).toHaveLength(
			0,
		);
		const puts = calls.filter((call) => call.init?.method === "PUT");
		expect(puts).toHaveLength(2);
		expect(puts[0].url).toContain("/api/articles/42");
		const refreshPayload = JSON.parse(String(puts[0].init?.body)) as {
			article: { published: boolean; body_markdown: string };
		};
		expect(refreshPayload.article.published).toBe(false);
		expect(refreshPayload.article.body_markdown).toContain(
			"https://wintrover.github.io/evidence/p0d2g/README.md",
		);
		expect(refreshPayload.article.body_markdown).not.toContain("](/evidence");
		expect(persisted.state).toBe("published_verified");
		expect(persisted.platform).toBe("devto");
	});

	test("없으면 draft를 생성하고 PUT으로 발행 후 공개 GET으로 검증한다", async () => {
		const { fetchFn, calls } = articleApiRoutes({ createdDraftId: 501 });
		const { result } = await runInTmp(fetchFn);
		expect(result.state).toBe("published_verified");
		expect(result.method).toBe("created");
		expect(result.draftId).toBe(501);
		expect(result.id).toBe(501);
		expect(result.slug).toBe("publish-one-test");
		expect(result.attempts).toBe(2);
		const methods = calls.map((call) => call.init?.method ?? "GET");
		expect(methods).toEqual(["GET", "POST", "PUT", "GET"]);
	});

	test("공개 show가 404여도 latest 피드 폴백으로 published_verified가 된다", async () => {
		const { fetchFn, calls } = articleApiRoutes({
			createdDraftId: 501,
			verifyStatus: 404,
			latestFeed: [
				{
					id: 501,
					slug: "publish-one-test",
					published_at: "2026-06-01T00:00:00Z",
					canonical_url: CANONICAL,
					url: "https://dev.to/wintrover/publish-one-test",
				},
			],
		});
		const { result } = await runInTmp(fetchFn);
		expect(result.state).toBe("published_verified");
		expect(result.method).toBe("created");
		expect(result.id).toBe(501);
		expect(result.observedPublished).toBe(true);
		expect(publishOneExitCode(result)).toBe(0);
		expect(
			calls.filter((call) => call.url.includes("/api/articles/latest")),
		).toHaveLength(1);
	});

	test("검증이 실패하면 unknown으로 종료하고 6회까지 재시도한다", async () => {
		const { fetchFn, calls } = articleApiRoutes({
			createdDraftId: 501,
			published: false,
		});
		const { result } = await runInTmp(fetchFn);
		expect(result.state).toBe("unknown");
		expect(result.observedPublished).toBe(false);
		expect(publishOneExitCode(result)).toBe(1);
		const verifyCalls = calls.filter(
			(call) =>
				call.url.includes("/api/articles/wintrover/publish-one-test") &&
				!call.init?.method,
		);
		expect(verifyCalls).toHaveLength(6);
	});

	test("생성 POST가 5xx면 unknown이고 재시도 없이 종료한다", async () => {
		const routes = articleApiRoutes({ createdDraftId: 501 });
		routes.routes[1].respond = () => fakeResponse({ error: "boom" }, 500);
		let postCalls = 0;
		const fetchFn = async (url: string, init?: RequestInit) => {
			if (url.endsWith("/api/articles") && init?.method === "POST") {
				postCalls += 1;
			}
			return routes.fetchFn(url, init);
		};
		const { result } = await runInTmp(fetchFn);
		expect(result.state).toBe("unknown");
		expect(result.attempts).toBe(1);
		expect(postCalls).toBe(1);
		expect(publishOneExitCode(result)).toBe(1);
	});

	test("생성 POST가 4xx면 failed로 종료한다", async () => {
		const routes = articleApiRoutes({ createdDraftId: 501 });
		routes.routes[1].respond = () => fakeResponse({ error: "no" }, 422);
		const { result } = await runInTmp(routes.fetchFn);
		expect(result.state).toBe("failed");
		expect(publishOneExitCode(result)).toBe(1);
	});

	test("post_response_loss 주입은 응답을 버리고 unknown으로 종료하며 PUT이 없다", async () => {
		const { fetchFn, calls } = articleApiRoutes({ createdDraftId: 501 });
		const { result } = await runInTmp(fetchFn, {
			failInjection: "post_response_loss",
		});
		expect(result.state).toBe("unknown");
		expect(result.method).toBe("unknown");
		expect(result.attempts).toBe(1);
		expect(publishOneExitCode(result)).toBe(1);
		expect(calls.filter((call) => call.init?.method === "PUT")).toHaveLength(0);
		expect(calls.filter((call) => call.init?.method === "POST")).toHaveLength(
			1,
		);
	});

	test("pre_post 주입은 목록 조회 후 쓰기 없이 failed로 종료한다", async () => {
		const { fetchFn, calls } = articleApiRoutes({
			existing: [
				article({ id: 42, published: false, canonical_url: CANONICAL }),
			],
			createdDraftId: 42,
		});
		const { result } = await runInTmp(fetchFn, {
			failInjection: "pre_post",
		});
		expect(result.state).toBe("failed");
		expect(result.attempts).toBe(0);
		expect(publishOneExitCode(result)).toBe(1);
		expect(calls).toHaveLength(2);
	});

	test("복수 매칭은 ambiguous로 종료하고 쓰기가 없다", async () => {
		const { fetchFn, calls } = articleApiRoutes({
			existing: [
				article({ id: 1, published: false, canonical_url: CANONICAL }),
				article({
					id: 2,
					published: false,
					canonical_url: "https://wintrover.github.io/post/publish-one-test",
				}),
			],
		});
		const { result } = await runInTmp(fetchFn);
		expect(result.state).toBe("ambiguous");
		expect(result.method).toBe("failed");
		expect(publishOneExitCode(result)).toBe(1);
		expect(calls).toHaveLength(2);
		expect(calls.filter((call) => call.init?.method)).toHaveLength(0);
	});

	test("dry-run은 판결만 기록하고 쓰기 요청이 없다", async () => {
		const { fetchFn, calls } = articleApiRoutes({
			existing: [
				article({ id: 42, published: false, canonical_url: CANONICAL }),
			],
			createdDraftId: 42,
		});
		const { result } = await runInTmp(fetchFn, { dryRun: true });
		expect(result.state).toBe("dry_run");
		expect(result.method).toBe("none");
		expect(publishOneExitCode(result)).toBe(0);
		expect(calls.filter((call) => call.init?.method)).toHaveLength(0);
	});

	test("DEVTO_API_KEY가 없으면 failed로 종료하고 결과 파일을 쓴다", async () => {
		vi.stubEnv("DEVTO_API_KEY", "");
		const { fetchFn, calls } = articleApiRoutes({ createdDraftId: 501 });
		const tmp = withTempDir();
		try {
			const postPath = writeTempPost(tmp.dir);
			const resultPath = path.join(tmp.dir, "publish-result.json");
			const result = await runPublishOne({
				postPath,
				platform: "devto",
				dryRun: false,
				failInjection: "none",
				publicBaseUrl: "https://wintrover.github.io/",
				resultPath,
				fetchFn,
				sleepFn: async () => {},
			});
			expect(result.state).toBe("failed");
			expect(result.method).toBe("failed");
			expect(publishOneExitCode(result)).toBe(1);
			expect(fs.existsSync(resultPath)).toBe(true);
			expect(calls).toHaveLength(0);
		} finally {
			tmp.dispose();
		}
	});

	test("존재하지 않는 포스트 파일은 failed로 종료한다", async () => {
		const { fetchFn, calls } = articleApiRoutes({ createdDraftId: 501 });
		const tmp = withTempDir();
		try {
			const resultPath = path.join(tmp.dir, "publish-result.json");
			const result = await runPublishOne({
				postPath: path.join(tmp.dir, "missing.md"),
				platform: "devto",
				dryRun: false,
				failInjection: "none",
				apiKey: "test-key",
				publicBaseUrl: "https://wintrover.github.io/",
				resultPath,
				fetchFn,
				sleepFn: async () => {},
			});
			expect(result.state).toBe("failed");
			expect(fs.existsSync(resultPath)).toBe(true);
			expect(calls).toHaveLength(0);
		} finally {
			tmp.dispose();
		}
	});
});

describe("draft-only runPublishOne", () => {
	test("새 초안을 만들고 /me/all의 published:false로 검증한다", async () => {
		const { fetchFn, calls } = articleApiRoutes({ createdDraftId: 501 });
		const { result } = await runInTmp(fetchFn, { draftOnly: true });
		expect(result.state).toBe("draft_verified");
		expect(result.observedDraft).toBe(true);
		expect(result.observedPublished).toBe(false);
		expect(result.id).toBe(501);
		expect(calls.filter((call) => call.init?.method === "PUT")).toHaveLength(0);
	});

	test("기존 초안은 PUT으로 본문을 재동기화하고 published:false로 검증한다", async () => {
		const draft = article({
			id: 42,
			published: false,
			canonical_url: CANONICAL,
		});
		const { fetchFn, calls } = articleApiRoutes({ existing: [draft] });
		const { result } = await runInTmp(fetchFn, { draftOnly: true });
		expect(result.state).toBe("draft_verified");
		expect(result.observedDraft).toBe(true);
		expect(result.observedPublished).toBe(false);
		expect(result.id).toBe(42);
		expect(calls.filter((call) => call.init?.method === "POST")).toHaveLength(
			0,
		);
		const puts = calls.filter((call) => call.init?.method === "PUT");
		expect(puts).toHaveLength(1);
		expect(puts[0].url).toContain("/api/articles/42");
		const payload = JSON.parse(String(puts[0].init?.body)) as {
			article: { published: boolean; body_markdown: string };
		};
		expect(payload.article.published).toBe(false);
		expect(payload.article.body_markdown).toContain(
			"[Evidence](https://wintrover.github.io/evidence/p0d2g/README.md)",
		);
		expect(payload.article.body_markdown).not.toContain("](/evidence");
	});

	test("생성 POST 본문의 루트 상대 링크도 절대 URL로 변환된다", async () => {
		const { fetchFn, calls } = articleApiRoutes({ createdDraftId: 501 });
		const { result } = await runInTmp(fetchFn, { draftOnly: true });
		expect(result.state).toBe("draft_verified");
		const posts = calls.filter((call) => call.init?.method === "POST");
		expect(posts).toHaveLength(1);
		const payload = JSON.parse(String(posts[0].init?.body)) as {
			article: { body_markdown: string };
		};
		expect(payload.article.body_markdown).toContain(
			"[Evidence](https://wintrover.github.io/evidence/p0d2g/README.md)",
		);
		expect(payload.article.body_markdown).not.toContain("](/evidence");
	});

	test("재동기화 PUT이 5xx면 unknown으로 종료하고 재쓰기가 없다", async () => {
		const draft = article({
			id: 42,
			published: false,
			canonical_url: CANONICAL,
		});
		const routes = articleApiRoutes({ existing: [draft] });
		let putCalls = 0;
		const fetchFn = async (url: string, init?: RequestInit) => {
			if (url.includes("/api/articles/42") && init?.method === "PUT") {
				putCalls += 1;
				return fakeResponse({ error: "boom" }, 503);
			}
			return routes.fetchFn(url, init);
		};
		const { result } = await runInTmp(fetchFn, { draftOnly: true });
		expect(result.state).toBe("unknown");
		expect(publishOneExitCode(result)).toBe(1);
		expect(putCalls).toBe(1);
	});

	test("재동기화 PUT이 4xx면 failed로 종료한다", async () => {
		const draft = article({
			id: 42,
			published: false,
			canonical_url: CANONICAL,
		});
		const routes = articleApiRoutes({ existing: [draft] });
		const fetchFn = async (url: string, init?: RequestInit) => {
			if (url.includes("/api/articles/42") && init?.method === "PUT") {
				return fakeResponse({ error: "no" }, 422);
			}
			return routes.fetchFn(url, init);
		};
		const { result } = await runInTmp(fetchFn, { draftOnly: true });
		expect(result.state).toBe("failed");
		expect(publishOneExitCode(result)).toBe(1);
	});

	test("이미 공개된 글은 published_exists로 실패한다", async () => {
		const published = article({
			id: 7,
			published: true,
			canonical_url: CANONICAL,
		});
		const { fetchFn, calls } = articleApiRoutes({ existing: [published] });
		const { result } = await runInTmp(fetchFn, { draftOnly: true });
		expect(result.state).toBe("published_exists");
		expect(publishOneExitCode(result)).toBe(1);
		expect(calls.filter((call) => call.init?.method)).toHaveLength(0);
	});

	test("응답 유실 주입은 unknown으로 끝나고 재POST하지 않는다", async () => {
		const { fetchFn, calls } = articleApiRoutes({ existing: [] });
		const { result } = await runInTmp(fetchFn, {
			draftOnly: true,
			failInjection: "post_response_loss",
		});
		expect(result.state).toBe("unknown");
		expect(publishOneExitCode(result)).toBe(1);
		expect(calls.filter((call) => call.init?.method === "POST")).toHaveLength(
			1,
		);
	});
});

describe("DEV.to combined draft", () => {
	const COMPANION_CANONICAL =
		"https://wintrover.github.io/post/companion-post/";

	function writeCombinedPosts(dir: string) {
		const representativePath = path.join(dir, "2026-06-01-1.md");
		const companionPath = path.join(dir, "2026-06-01-2.md");
		fs.writeFileSync(
			representativePath,
			[
				"---",
				'title: "Representative Post"',
				"description: representative summary",
				"tags: [Axiom, Rust]",
				`canonical_url: ${CANONICAL}`,
				"---",
				"",
				"## References",
				"",
				"- [Representative source](https://example.com/rep)",
				"- [Shared source](https://example.com/shared)",
				"",
				"<hr />",
				"",
				"Representative intro.",
				"",
				"## 1) Representative section",
				"",
				"See [the companion report](/post/companion-post/).",
				"",
				"## 2) Representative conclusion",
				"",
				"Representative ending.",
				"",
			].join("\n"),
			"utf-8",
		);
		fs.writeFileSync(
			companionPath,
			[
				"---",
				'title: "Companion Post"',
				"description: companion summary",
				"tags: [Rust, Kani]",
				`canonical_url: ${COMPANION_CANONICAL}`,
				"---",
				"",
				"## References",
				"",
				"- [Shared source](https://example.com/shared)",
				"- [Companion source](https://example.com/companion)",
				"",
				"<hr />",
				"",
				"Companion intro.",
				"",
				"## 1) Companion section",
				"",
				"See [the representative report](/post/publish-one-test/).",
				"",
			].join("\n"),
			"utf-8",
		);
		const combined: DevtoCombinedDraft = {
			title: "Combined title",
			description: "Combined description",
			representativePath,
			companionPath,
		};
		return { representativePath, companionPath, combined };
	}

	async function runCombined(
		dir: string,
		postPath: string,
		combined: DevtoCombinedDraft,
		fetchFn: (url: string, init?: RequestInit) => Promise<Response>,
	) {
		const resultPath = path.join(dir, "publish-result.json");
		return runPublishOne({
			postPath,
			platform: "devto",
			dryRun: false,
			draftOnly: true,
			failInjection: "none",
			apiKey: "test-key",
			publicBaseUrl: "https://wintrover.github.io/",
			resultPath,
			fetchFn,
			sleepFn: async () => {},
			combinedDrafts: [combined],
		});
	}

	function combinedDraftServer(options: {
		existing?: DevtoArticle[];
		ignorePut?: boolean;
	}) {
		let articles = [...(options.existing ?? [])];
		const calls: FakeRequest[] = [];
		const fetchFn = async (url: string, init?: RequestInit) => {
			calls.push({ url, init });
			if (url.includes("/api/articles/me/all")) {
				const page = Number(new URL(url).searchParams.get("page") || "1");
				return fakeResponse(page === 1 ? articles : []);
			}
			if (url.endsWith("/api/articles") && (init?.method ?? "GET") === "POST") {
				const created = article({
					id: 999,
					title: "unexpected",
					canonical_url: CANONICAL,
				});
				articles = [...articles, created];
				return fakeResponse(created);
			}
			if (url.includes("/api/articles/") && init?.method === "PUT") {
				const id = Number(url.split("/api/articles/")[1]);
				const payload = JSON.parse(String(init?.body ?? "{}")) as {
					article: Partial<DevtoArticle> & {
						body_markdown?: string;
						tags?: string[];
					};
				};
				if (!options.ignorePut) {
					articles = articles.map((item) =>
						item.id === id
							? {
									...item,
									title: payload.article.title,
									description: payload.article.description,
									canonical_url: payload.article.canonical_url,
									body_markdown: payload.article.body_markdown,
									published: false,
								}
							: item,
					);
				}
				return fakeResponse({
					id,
					slug: "combined",
					url: "https://dev.to/wintrover/combined",
				});
			}
			return fakeResponse({ error: "unexpected" }, 599);
		};
		return { fetchFn, calls };
	}

	test("배경 자료와 번호 절을 한 본문으로 합치며 중복 자료는 한 번만 남긴다", () => {
		const first = [
			"",
			"## References",
			"",
			"- [First source](https://example.com/one)",
			"- [Shared source](https://example.com/shared)",
			"",
			"<hr />",
			"",
			"First intro.",
			"",
			"## 1) First section",
			"",
			"Body one.",
			"",
			"## 2) First conclusion",
			"",
			"End one.",
			"",
		].join("\n");
		const second = [
			"",
			"## References",
			"",
			"- [Shared source](https://example.com/shared)",
			"- [Second source](https://example.com/two)",
			"",
			"<hr />",
			"",
			"Second intro.",
			"",
			"## 1) Second section",
			"",
			"Body two.",
			"",
		].join("\n");
		const body = composeDevtoCombinedBody([first, second]);
		expect(body.match(/^## References$/gm)).toHaveLength(1);
		expect(body.match(/^- /gm)).toHaveLength(3);
		expect(body.match(/Shared source/g)).toHaveLength(1);
		expect(body).toContain("First intro.");
		expect(body).toContain("Second intro.");
		expect(body).toContain("## 1) First section");
		expect(body).toContain("## 2) First conclusion");
		expect(body).toContain("## 3) Second section");
		expect(body).not.toContain("## 1) Second section");
	});

	test("등록된 대표 경로와 보조 경로를 구별하고 미등록 경로는 무시한다", () => {
		const representative = resolveDevtoCombinedDraft(
			"src/posts/archright/2026-12-15-31.md",
		);
		expect(representative?.role).toBe("representative");
		const companion = resolveDevtoCombinedDraft(
			"src/posts/archright/2026-12-15-32.md",
		);
		expect(companion?.role).toBe("companion");
		expect(
			resolveDevtoCombinedDraft("src/posts/archright/2026-11-20-30.md"),
		).toBeNull();
	});

	test("대표 글은 기존 비공개 초안에만 합본을 PUT하고 새로 만들지 않는다", async () => {
		const tmp = withTempDir();
		try {
			const { representativePath, combined } = writeCombinedPosts(tmp.dir);
			const server = combinedDraftServer({
				existing: [
					article({
						id: 501,
						title: "Old title",
						canonical_url: CANONICAL,
						published: false,
					}),
				],
			});
			const result = await runCombined(
				tmp.dir,
				representativePath,
				combined,
				server.fetchFn,
			);
			expect(result.state).toBe("draft_verified");
			expect(result.method).toBe("adopted_draft");
			expect(result.draftId).toBe(501);
			expect(result.observedDraft).toBe(true);
			expect(result.observedPublished).toBe(false);
			const puts = server.calls.filter((call) => call.init?.method === "PUT");
			expect(puts).toHaveLength(1);
			expect(
				server.calls.filter((call) => call.init?.method === "POST"),
			).toHaveLength(0);
			const payload = JSON.parse(String(puts[0].init?.body)) as {
				article: {
					title: string;
					description: string;
					published: boolean;
					body_markdown: string;
					canonical_url: string;
				};
			};
			expect(payload.article.title).toBe("Combined title");
			expect(payload.article.description).toBe("Combined description");
			expect(payload.article.published).toBe(false);
			expect(payload.article.canonical_url).toBe(CANONICAL);
			expect(payload.article.body_markdown).toContain("## References");
			expect(payload.article.body_markdown).toContain(
				"https://example.com/shared",
			);
			expect(payload.article.body_markdown).toContain(COMPANION_CANONICAL);
			expect(payload.article.body_markdown).toContain(
				"https://wintrover.github.io/post/publish-one-test/",
			);
			for (const heading of ["## 1)", "## 2)", "## 3)"]) {
				expect(payload.article.body_markdown).toContain(heading);
			}
			expect(payload.article.body_markdown).not.toContain("## 1) Companion");
		} finally {
			tmp.dispose();
		}
	});

	test("보조 글 경로 요청은 DEV.to 요청 없이 failed로 끝난다", async () => {
		const tmp = withTempDir();
		try {
			const { companionPath, combined } = writeCombinedPosts(tmp.dir);
			const calls: FakeRequest[] = [];
			const fetchFn = async (url: string, init?: RequestInit) => {
				calls.push({ url, init });
				return fakeResponse({ error: "must not be called" }, 599);
			};
			const result = await runCombined(
				tmp.dir,
				companionPath,
				combined,
				fetchFn,
			);
			expect(result.state).toBe("failed");
			expect(publishOneExitCode(result)).toBe(1);
			expect(calls).toHaveLength(0);
		} finally {
			tmp.dispose();
		}
	});

	test("대표 canonical과 맞는 초안이 없으면 제목만 같은 초안도 쓰지 않는다", async () => {
		const tmp = withTempDir();
		try {
			const { representativePath, combined } = writeCombinedPosts(tmp.dir);
			const server = combinedDraftServer({
				existing: [
					article({
						id: 502,
						title: "Combined title",
						canonical_url: "https://wintrover.github.io/post/other/",
						published: false,
					}),
				],
			});
			const result = await runCombined(
				tmp.dir,
				representativePath,
				combined,
				server.fetchFn,
			);
			expect(result.state).toBe("failed");
			expect(publishOneExitCode(result)).toBe(1);
			expect(server.calls.filter((call) => call.init?.method)).toHaveLength(0);
		} finally {
			tmp.dispose();
		}
	});

	test("PUT 뒤 인증 목록에 합본 제목·본문이 관측되지 않으면 unknown으로 남는다", async () => {
		const tmp = withTempDir();
		try {
			const { representativePath, combined } = writeCombinedPosts(tmp.dir);
			const server = combinedDraftServer({
				ignorePut: true,
				existing: [
					article({
						id: 503,
						title: "Old title",
						canonical_url: CANONICAL,
						published: false,
					}),
				],
			});
			const result = await runCombined(
				tmp.dir,
				representativePath,
				combined,
				server.fetchFn,
			);
			expect(result.state).toBe("unknown");
			expect(result.observedDraft).not.toBe(true);
			expect(publishOneExitCode(result)).toBe(1);
			expect(
				server.calls.filter((call) => call.init?.method === "POST"),
			).toHaveLength(0);
		} finally {
			tmp.dispose();
		}
	});
});

describe("publish-one helpers", () => {
	test("buildGithubRunUrl은 환경 변수가 모일 때만 URL을 만든다", () => {
		expect(buildGithubRunUrl({})).toBeUndefined();
		expect(
			buildGithubRunUrl({
				GITHUB_SERVER_URL: "https://github.com",
				GITHUB_REPOSITORY: "wintrover/wintrover.github.io",
				GITHUB_RUN_ID: "123",
			}),
		).toBe("https://github.com/wintrover/wintrover.github.io/actions/runs/123");
	});

	test("publishOneExitCode 매핑을 적용한다", () => {
		const base = {
			platform: "devto" as const,
			postPath: "p.md",
			canonicalUrl: CANONICAL,
			method: "unknown" as const,
			attempts: 0,
			observedAt: "2026-06-01T00:00:00.000Z",
		};
		expect(publishOneExitCode({ ...base, state: "published_verified" })).toBe(
			0,
		);
		expect(publishOneExitCode({ ...base, state: "already_published" })).toBe(0);
		expect(publishOneExitCode({ ...base, state: "draft_verified" })).toBe(0);
		expect(publishOneExitCode({ ...base, state: "published_exists" })).toBe(1);
		expect(publishOneExitCode({ ...base, state: "dry_run" })).toBe(0);
		expect(publishOneExitCode({ ...base, state: "failed" })).toBe(1);
		expect(publishOneExitCode({ ...base, state: "unknown" })).toBe(1);
		expect(publishOneExitCode({ ...base, state: "ambiguous" })).toBe(1);
	});

	test("buildPublishOneSummary는 상태와 링크를 요약한다", () => {
		const summary = buildPublishOneSummary({
			platform: "devto",
			postPath: "src/posts/archright/2026-05-04-6.md",
			canonicalUrl: CANONICAL,
			state: "published_verified",
			method: "created",
			id: 501,
			slug: "publish-one-test",
			url: "https://dev.to/wintrover/publish-one-test",
			observedPublished: true,
			attempts: 2,
			observedAt: "2026-06-01T00:00:00.000Z",
			runUrl:
				"https://github.com/wintrover/wintrover.github.io/actions/runs/123",
		});
		expect(summary).toContain("## Publish One Result");
		expect(summary).toContain("- state: `published_verified`");
		expect(summary).toContain("- method: `created`");
		expect(summary).toContain("- attempts: 2");
		expect(summary).toContain("actions/runs/123");
	});
});

describe("LinkedIn auto-posting guard", () => {
	afterEach(() => {
		delete process.env.LINKEDIN_AUTOPOST_ENABLED;
	});

	test("기본 플랫폼은 devto 하나다", () => {
		expect(parsePlatforms()).toEqual(["devto"]);
	});

	test("LINKEDIN_AUTOPOST_ENABLED가 없으면 LinkedIn을 거부한다", () => {
		delete process.env.LINKEDIN_AUTOPOST_ENABLED;
		expect(isLinkedInAutoPostEnabled()).toBe(false);
		expect(() => parsePlatforms("linkedin")).toThrow(/disabled/);
	});

	test("명시적 true일 때만 LinkedIn을 허용한다", () => {
		process.env.LINKEDIN_AUTOPOST_ENABLED = "true";
		expect(isLinkedInAutoPostEnabled()).toBe(true);
		expect(parsePlatforms("linkedin")).toEqual(["linkedin"]);
	});
});
