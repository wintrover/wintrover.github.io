import { fireEvent, render, screen } from "@testing-library/svelte";
import fc from "fast-check";
import { get, writable } from "svelte/store";
import { push } from "svelte-spa-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Post } from "../src/lib/postLoader";
import { buildSidebarData } from "../src/lib/postQuery";
import { selectedCategory } from "../src/stores/category";

// Mock the posts store
vi.mock("../src/stores/posts", () => ({
	posts: writable<Post[]>([]),
	ensurePostsLoaded: vi.fn().mockResolvedValue([]),
}));

// Now import Sidebar and posts (mocked)
import Sidebar from "../src/components/Sidebar.svelte";
import { posts } from "../src/stores/posts";

// Mock svelte-spa-router
vi.mock("svelte-spa-router", () => ({
	push: vi.fn(),
}));

describe("Sidebar Component", () => {
	const safeText = (minLength: number, maxLength: number) =>
		fc.string({
			unit: fc.constantFrom(
				..."abcdefghijklmnopqrstuvwxyz0123456789_-".split(""),
			),
			minLength,
			maxLength,
		});

	const mockPosts = [
		{
			fileName: "post-1",
			title: "Post 1",
			category: "Personal project",
			tags: ["Svelte"],
			slug: "post-1",
			date: "2023-10-01",
			excerpt: "",
			html: "",
			content: "",
		},
		{
			fileName: "post-2",
			title: "Post 2",
			category: "Company Work",
			tags: ["Vitest"],
			slug: "post-2",
			date: "2023-10-02",
			excerpt: "",
			html: "",
			content: "",
		},
		{
			fileName: "post-3",
			title: "Post 3",
			category: "Personal project",
			tags: ["Svelte"],
			slug: "post-3",
			date: "2023-10-03",
			excerpt: "",
			html: "",
			content: "",
		},
	] satisfies Post[];

	beforeEach(() => {
		posts.set(mockPosts);
		selectedCategory.set("all");
		vi.clearAllMocks();

		// Reset window width
		Object.defineProperty(window, "innerWidth", {
			writable: true,
			configurable: true,
			value: 1024,
		});
	});

	test("카테고리 목록이 올바르게 표시되어야 함", () => {
		render(Sidebar);

		expect(screen.getByText(/All Posts \(3\)/)).toBeInTheDocument();
		expect(screen.getByText(/Personal project \(2\)/)).toBeInTheDocument();
		expect(screen.getByText(/Company Work \(1\)/)).toBeInTheDocument();
		expect(screen.getByText(/CVFactory \(0\)/)).toBeInTheDocument();
		expect(screen.getByText(/SMBholdings \(0\)/)).toBeInTheDocument();
		expect(screen.queryByText(/Svelte \(2\)/)).toBeNull();
		expect(screen.queryByText(/Vitest \(1\)/)).toBeNull();
		expect(screen.queryByText("Integrity Proof Engineer")).toBeNull();
	});

	test("사이드바 주요 영역은 모션 훅 클래스를 가져야 함", () => {
		render(Sidebar);
		expect(
			document.querySelector(".profile-section.motion-reveal"),
		).not.toBeNull();
		expect(
			document.querySelector(".category-list.motion-stagger-list"),
		).not.toBeNull();
		expect(
			document.querySelector(".sidebar-module.motion-reveal"),
		).not.toBeNull();
	});

	test("카테고리 클릭 시 selectedCategory가 업데이트되고 경로가 이동해야 함", async () => {
		render(Sidebar);

		const projectButton = screen.getByText(/Personal project \(2\)/);
		await fireEvent.click(projectButton);

		expect(get(selectedCategory)).toBe("Personal project");
		expect(push).toHaveBeenCalledWith("/category/personal-project");
	});

	test("All Posts 클릭 시 'all'로 설정되고 홈으로 이동해야 함", async () => {
		selectedCategory.set("Personal project");
		render(Sidebar);

		const allPostsButton = screen.getByText(/All Posts \(3\)/);
		await fireEvent.click(allPostsButton);

		expect(get(selectedCategory)).toBe("all");
		expect(push).toHaveBeenCalledWith("/");
	});

	test("서브주제 클릭 시 selectedCategory가 업데이트되고 태그 경로로 이동해야 함", async () => {
		render(Sidebar);

		const tagButton = screen.getByText(/SMBholdings \(0\)/);
		await fireEvent.click(tagButton);

		expect(get(selectedCategory)).toBe("Company Work - smbholdings");
		expect(push).toHaveBeenCalledWith("/category/company-work/tag/smbholdings");
	});

	test("사이드바는 아바타만 유지하고 프로필 이름·직함과 About 소개 문구를 노출하지 않아야 함", () => {
		render(Sidebar);

		expect(screen.getByAltText("Suhyok Yoon")).toBeInTheDocument();
		expect(screen.queryByText("Suhyok Yoon")).toBeNull();
		expect(screen.queryByText("Integrity Proof Engineer")).toBeNull();
		expect(screen.queryByRole("heading", { name: "About" })).toBeNull();
		expect(
			screen.queryByText(
				"An Integrity Proof Engineer turning claims about software into explicit, machine-reproducible evidence.",
			),
		).toBeNull();
		expect(document.querySelector(".sidebar-header")).not.toBeNull();
		expect(document.querySelector(".site-name")).toBeNull();
		expect(document.querySelector(".site-description")).toBeNull();
	});

	test("아바타는 링크가 아니고 클릭 시 이동하지 않아야 함", async () => {
		render(Sidebar);

		const avatar = screen.getByAltText("Suhyok Yoon");
		await fireEvent.click(avatar);

		expect(get(selectedCategory)).toBe("all");
		expect(avatar.closest("a")).toBeNull();
		expect(push).not.toHaveBeenCalled();
	});

	test("resume 링크 클릭 시 resume로 이동해야 함", async () => {
		render(Sidebar);

		const resumeLink = screen.getByRole("link", { name: "resume" });
		await fireEvent.click(resumeLink);

		expect(push).toHaveBeenCalledWith("/resume/");
	});

	test("모바일 환경에서 resume 클릭 시 toggle-sidebar 이벤트 발생 확인", async () => {
		Object.defineProperty(window, "innerWidth", {
			writable: true,
			configurable: true,
			value: 500,
		});

		const toggleSpy = vi.fn();
		document.addEventListener("toggle-sidebar", toggleSpy);

		render(Sidebar);
		const resumeLink = screen.getByRole("link", { name: "resume" });

		await fireEvent.click(resumeLink);

		expect(push).toHaveBeenCalledWith("/resume/");
		expect(toggleSpy).toHaveBeenCalledTimes(1);

		document.removeEventListener("toggle-sidebar", toggleSpy);
	});

	test("모바일 환경에서 카테고리 클릭 시 toggle-sidebar 이벤트 발생 확인", async () => {
		// Mock window.innerWidth
		Object.defineProperty(window, "innerWidth", {
			writable: true,
			configurable: true,
			value: 500,
		});

		const toggleSpy = vi.fn();
		document.addEventListener("toggle-sidebar", toggleSpy);

		render(Sidebar);
		const categoryButton = screen.getByText(/All Posts/i);

		await fireEvent.click(categoryButton);

		expect(toggleSpy).toHaveBeenCalled();

		document.removeEventListener("toggle-sidebar", toggleSpy);
	});

	test("PBT: 카테고리 카운트가 posts와 일치해야 함", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.record({
						fileName: safeText(1, 12),
						title: safeText(1, 12),
						category: fc.oneof(
							fc.constant(undefined),
							fc.constant(""),
							fc.constantFrom(
								"Personal project",
								"Company Work",
								"Tech",
								"Life",
								"General",
							),
						),
						tags: fc.array(safeText(1, 10), {
							maxLength: 4,
						}),
						slug: safeText(1, 12),
						date: fc.string({ minLength: 1, maxLength: 20 }),
						excerpt: fc.string({ maxLength: 50 }),
						html: fc.string({ maxLength: 50 }),
						content: fc.string({ maxLength: 50 }),
					}),
					{ minLength: 0, maxLength: 20 },
				),
				(generated) => {
					document.body.innerHTML = "";
					const normalized: Post[] = generated.map((post) => ({
						...post,
						category: post.category ?? "",
					}));
					posts.set(normalized);
					selectedCategory.set("all");
					vi.clearAllMocks();

					const { unmount } = render(Sidebar);

					expect(
						screen.getByText(
							new RegExp(`All Posts \\(${normalized.length}\\)`),
						),
					).toBeInTheDocument();

					const counts = new Map<string, number>();
					for (const p of normalized) {
						if (!p.category) continue;
						counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
					}

					for (const [cat, count] of counts.entries()) {
						const escaped = cat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
						expect(
							screen.getByText(new RegExp(`${escaped} \\(${count}\\)`)),
						).toBeInTheDocument();
					}

					unmount();
				},
			),
			{ numRuns: 50 },
		);
	});

	test("buildSidebarData는 허용된 서브주제만 포함해야 함", () => {
		const generatedPosts: Post[] = [
			{
				fileName: "a",
				title: "A",
				category: "Company Work",
				tags: ["AI", "SMBholdings"],
				slug: "a",
				date: "2024-01-01",
				excerpt: "",
				html: "",
				content: "",
			},
		];
		const config = {
			categories: {
				company: { name: "Company Work", tags: ["Vitest", "SMBholdings"] },
			},
		};

		const result = buildSidebarData(generatedPosts, config);
		const companyGroup = result.categoryGroups.find(
			(group) => group.category.label === "Company Work",
		);

		expect(result.allPostsItem.count).toBe(1);
		expect(companyGroup).toBeDefined();
		expect(companyGroup?.tags.map((tag) => tag.label)).toEqual(["SMBholdings"]);
		expect(
			companyGroup?.tags.find((tag) => tag.label === "SMBholdings")?.count,
		).toBe(1);
	});

	test("buildSidebarData는 configured 태그가 없는 카테고리엔 태그 목록을 만들지 않아야 함", () => {
		const generatedPosts: Post[] = [
			{
				fileName: "b",
				title: "B",
				category: "Personal project",
				tags: ["Svelte"],
				slug: "b",
				date: "2024-01-02",
				excerpt: "",
				html: "",
				content: "",
			},
		];
		const config = {
			categories: {
				project: { name: "Personal project", tags: [] },
			},
		};

		const result = buildSidebarData(generatedPosts, config);
		const projectGroup = result.categoryGroups.find(
			(group) => group.category.label === "Personal project",
		);

		expect(projectGroup).toBeDefined();
		expect(projectGroup?.tags).toHaveLength(0);
	});

	test("buildSidebarData는 Archright의 Axiom 서브토픽을 3단 계층으로 만들어야 함", () => {
		const makePost = (fileName: string, tags: string[]): Post => ({
			fileName,
			title: fileName,
			category: "Archright",
			tags,
			slug: fileName,
			date: "2024-01-03",
			excerpt: "",
			html: "",
			content: "",
		});
		const generatedPosts = [
			makePost("external", ["Axiom", "Axiom for External Repos"]),
			makePost("logs-1", ["Axiom", "Axiom logs"]),
			makePost("logs-2", ["Axiom", "Axiom logs"]),
		];
		const config = {
			categories: {
				archright: {
					name: "Archright",
					tags: ["Axiom"],
					subtopicGroups: [
						{
							label: "Axiom",
							children: ["Axiom for External Repos", "Axiom logs"],
						},
					],
				},
			},
		};

		const result = buildSidebarData(generatedPosts, config);
		const archrightGroup = result.categoryGroups.find(
			(group) => group.category.label === "Archright",
		);

		expect(archrightGroup?.tags.map((tag) => [tag.label, tag.count])).toEqual([
			["Axiom", 3],
		]);
		expect(
			archrightGroup?.tags[0]?.children?.map((tag) => [tag.label, tag.count]),
		).toEqual([
			["Axiom for External Repos", 1],
			["Axiom logs", 2],
		]);
	});

	test("Archright의 Axiom 트리를 렌더링하고 하위 항목으로 이동해야 함", async () => {
		const makePost = (fileName: string, tags: string[]): Post => ({
			fileName,
			title: fileName,
			category: "Archright",
			tags,
			slug: fileName,
			date: "2024-01-03",
			excerpt: "",
			html: "",
			content: "",
		});
		posts.set([
			makePost("external", ["Axiom", "Axiom for External Repos"]),
			makePost("logs", ["Axiom", "Axiom logs"]),
		]);
		render(Sidebar);

		expect(screen.getByText("Axiom (2)")).toBeInTheDocument();
		expect(
			screen.getByText("Axiom for External Repos (1)"),
		).toBeInTheDocument();
		expect(screen.getByText("Axiom logs (1)")).toBeInTheDocument();

		const axiomNode = screen.getByText("Axiom (2)").closest("li");
		expect(axiomNode).not.toBeNull();
		const nestedSubtopicButtons = axiomNode
			? [...axiomNode.querySelectorAll(".subtopic-item")]
			: [];
		expect(nestedSubtopicButtons).toHaveLength(3);
		for (const button of nestedSubtopicButtons) {
			expect(button.classList.contains("subtopic-item")).toBe(true);
			expect(button.classList.contains("subtopic-leaf")).toBe(false);
		}

		await fireEvent.click(screen.getByText("Axiom for External Repos (1)"));

		expect(get(selectedCategory)).toBe("Archright - axiom-for-external-repos");
		expect(push).toHaveBeenCalledWith(
			"/category/archright/tag/axiom-for-external-repos",
		);
	});
});
