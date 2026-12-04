// outsource dependencies
import { vi, it, expect, describe, afterEach } from "vitest";

// local dependencies
import { fetchGithubProfile } from "./github";

const makeUserResponse = (overrides: {
    id?: number;
    login?: string;
    name?: string | null;
}) =>
    new Response(
        JSON.stringify({
            id: 1,
            login: "octocat",
            name: "Mona Lisa",
            ...overrides,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
    );

const makeEmailsResponse = (
    emails: { email: string; primary: boolean; verified: boolean }[],
) =>
    new Response(JSON.stringify(emails), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });

const makeErrorResponse = (status: number) =>
    new Response(JSON.stringify({ message: "error" }), { status });

const stubFetch = (
    userRes: Response,
    emailsRes: Response,
): ReturnType<typeof vi.fn> => {
    const spy = vi.fn((url: string) => {
        if (url === "https://api.github.com/user/emails")
            return Promise.resolve(emailsRes);
        return Promise.resolve(userRes);
    });
    vi.stubGlobal("fetch", spy);
    return spy;
};

afterEach(() => vi.unstubAllGlobals());

describe("fetchGithubProfile — email selection", () => {
    it("picks the email that is both primary and verified", async () => {
        stubFetch(
            makeUserResponse({ name: "Mona Lisa" }),
            makeEmailsResponse([
                {
                    email: "verified-nonprimary@example.com",
                    primary: false,
                    verified: true,
                },
                {
                    email: "primary-verified@example.com",
                    primary: true,
                    verified: true,
                },
                {
                    email: "primary-unverified@example.com",
                    primary: true,
                    verified: false,
                },
            ]),
        );

        const profile = await fetchGithubProfile("tok");
        expect(profile.email).toBe("primary-verified@example.com");
    });

    it("returns null when the primary email is unverified and no verified primary exists", async () => {
        stubFetch(
            makeUserResponse({ name: "Mona Lisa" }),
            makeEmailsResponse([
                {
                    email: "primary-unverified@example.com",
                    primary: true,
                    verified: false,
                },
            ]),
        );

        const profile = await fetchGithubProfile("tok");
        expect(profile.email).toBeNull();
    });
});

describe("fetchGithubProfile — name resolution", () => {
    it("uses name when present, trimmed", async () => {
        stubFetch(
            makeUserResponse({ login: "octocat", name: "  Mona Lisa  " }),
            makeEmailsResponse([
                { email: "user@example.com", primary: true, verified: true },
            ]),
        );

        const profile = await fetchGithubProfile("tok");
        expect(profile.name).toBe("Mona Lisa");
    });

    it("falls back to login when name is null", async () => {
        stubFetch(
            makeUserResponse({ login: "octocat", name: null }),
            makeEmailsResponse([
                { email: "user@example.com", primary: true, verified: true },
            ]),
        );

        const profile = await fetchGithubProfile("tok");
        expect(profile.name).toBe("octocat");
    });

    it("falls back to login when name is whitespace only", async () => {
        stubFetch(
            makeUserResponse({ login: "octocat", name: "   " }),
            makeEmailsResponse([
                { email: "user@example.com", primary: true, verified: true },
            ]),
        );

        const profile = await fetchGithubProfile("tok");
        expect(profile.name).toBe("octocat");
    });
});

describe("fetchGithubProfile — error handling", () => {
    it("throws when /user/emails responds with 401", async () => {
        stubFetch(makeUserResponse({}), makeErrorResponse(401));

        await expect(fetchGithubProfile("tok")).rejects.toThrow(
            "GitHub API request failed",
        );
    });
});

describe("fetchGithubProfile — request headers", () => {
    it("sends Authorization: Bearer and X-GitHub-Api-Version on both requests", async () => {
        const spy = stubFetch(
            makeUserResponse({}),
            makeEmailsResponse([
                { email: "user@example.com", primary: true, verified: true },
            ]),
        );

        await fetchGithubProfile("my-token");

        expect(spy).toHaveBeenCalledTimes(2);
        for (const call of spy.mock.calls) {
            const headers = (call[1] as RequestInit).headers as Record<
                string,
                string
            >;
            expect(headers["Authorization"]).toBe("Bearer my-token");
            expect(headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
        }
    });
});
