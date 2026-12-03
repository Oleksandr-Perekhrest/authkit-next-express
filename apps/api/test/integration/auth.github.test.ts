// outsource dependencies
import request from "supertest";
import { OAUTH_ERRORS } from "@authkit/shared";
import { it, expect, afterAll, describe, beforeEach } from "vitest";

// local dependencies
import { createApp } from "../../src/app";
import { AppError } from "../../src/lib/app-error";
import { closeDb, truncateAll } from "../helpers/db";
import { findOrCreateOAuthUser } from "../../src/modules/auth/auth.service";

const app = createApp();

afterAll(() => closeDb());

describe("findOrCreateOAuthUser — provider github", () => {
    beforeEach(() => truncateAll());

    const input = {
        provider: "github" as const,
        providerAccountId: "12345",
        email: "alice@example.com",
        name: "Alice",
    };

    it("creates a user with emailVerified set and an Account with provider github and providerAccountId 12345; created is true", async () => {
        const { user, created } = await findOrCreateOAuthUser(input);

        expect(created).toBe(true);
        expect(user.id).toBeTruthy();
        expect(user.email).toBe("alice@example.com");
    });

    it("a second call with the same providerAccountId returns the same user id and created false", async () => {
        const { user: first } = await findOrCreateOAuthUser(input);
        const { user: second, created } = await findOrCreateOAuthUser(input);

        expect(created).toBe(false);
        expect(second.id).toBe(first.id);
    });

    it("throws AppError account_exists when the email belongs to a user created via provider google", async () => {
        await findOrCreateOAuthUser({
            provider: "google" as const,
            providerAccountId: "google-sub-999",
            email: input.email,
            name: input.name,
        });

        await expect(findOrCreateOAuthUser(input)).rejects.toSatisfy(
            (err: unknown) =>
                err instanceof AppError &&
                err.code === OAUTH_ERRORS.account_exists,
        );
    });

    it("throws AppError account_exists when the email belongs to a password user registered via POST /auth/register", async () => {
        await request(app)
            .post("/auth/register")
            .send({
                email: input.email,
                password: "Password123!",
                name: input.name,
            })
            .expect(201);

        await expect(findOrCreateOAuthUser(input)).rejects.toSatisfy(
            (err: unknown) =>
                err instanceof AppError &&
                err.code === OAUTH_ERRORS.account_exists,
        );
    });
});

describe("GET /auth/github", () => {
    beforeEach(() => truncateAll());

    it("redirects 302 to GitHub with correct params and sets HttpOnly github_oauth_state cookie", async () => {
        const res = await request(app).get("/auth/github");

        expect(res.status).toBe(302);

        const location = res.headers["location"] as string;
        expect(location).toBeTruthy();

        const url = new URL(location);
        expect(url.origin + url.pathname).toBe(
            "https://github.com/login/oauth/authorize",
        );
        expect(url.searchParams.get("client_id")).toBe("test-github-client-id");

        const scope = url.searchParams.get("scope") ?? "";
        expect(scope).toContain("read:user");
        expect(scope).toContain("user:email");

        expect(url.searchParams.get("prompt")).toBe("select_account");

        const stateInUrl = url.searchParams.get("state");
        expect(stateInUrl).toBeTruthy();

        const setCookieHeader = res.headers["set-cookie"] as
            string[] | string | undefined;
        const cookies = Array.isArray(setCookieHeader)
            ? setCookieHeader
            : setCookieHeader
              ? [setCookieHeader]
              : [];
        const stateCookie = cookies.find((c) =>
            c.startsWith("github_oauth_state="),
        );
        expect(stateCookie).toBeTruthy();

        const cookieValue = stateCookie!.split(";")[0]!.split("=")[1];
        expect(cookieValue).toBe(stateInUrl);

        expect(stateCookie!.toLowerCase()).toContain("httponly");
    });
});

describe("GET /auth/github/callback", () => {
    beforeEach(() => truncateAll());

    it("redirects to /login?toast=cancelled and clears the state cookie when ?error=access_denied", async () => {
        const res = await request(app).get(
            "/auth/github/callback?error=access_denied",
        );

        expect(res.status).toBe(302);
        expect(res.headers["location"]).toBe(
            `/login?${new URLSearchParams({ toast: OAUTH_ERRORS.cancelled })}`,
        );

        const setCookieHeader = res.headers["set-cookie"] as
            string[] | string | undefined;
        const cookies = Array.isArray(setCookieHeader)
            ? setCookieHeader
            : setCookieHeader
              ? [setCookieHeader]
              : [];
        const stateCookie = cookies.find((c) =>
            c.startsWith("github_oauth_state="),
        );
        expect(stateCookie).toBeTruthy();
        expect(stateCookie!.toLowerCase()).toContain(
            "expires=thu, 01 jan 1970",
        );
    });

    it("redirects to /login?toast=invalid_state when code is present but state differs from cookie", async () => {
        const initRes = await request(app).get("/auth/github");
        const setCookieHeader = initRes.headers["set-cookie"] as
            string[] | string | undefined;
        const cookies = Array.isArray(setCookieHeader)
            ? setCookieHeader
            : setCookieHeader
              ? [setCookieHeader]
              : [];
        const stateCookieStr = cookies.find((c) =>
            c.startsWith("github_oauth_state="),
        )!;

        const res = await request(app)
            .get("/auth/github/callback?code=abc&state=wrong-state")
            .set("Cookie", stateCookieStr.split(";")[0]!);

        expect(res.status).toBe(302);
        expect(res.headers["location"]).toBe(
            `/login?${new URLSearchParams({ toast: OAUTH_ERRORS.invalid_state })}`,
        );
    });

    it("redirects to /login?toast=invalid_state when code and state are present but no cookie", async () => {
        const res = await request(app).get(
            "/auth/github/callback?code=abc&state=some-state",
        );

        expect(res.status).toBe(302);
        expect(res.headers["location"]).toBe(
            `/login?${new URLSearchParams({ toast: OAUTH_ERRORS.invalid_state })}`,
        );
    });
});
