// outsource dependencies
import { z } from "zod";
import type { RequestHandler } from "express";
import { decodeIdToken, generateState, generateCodeVerifier } from "arctic";
import {
    OAUTH_ERRORS,
    GOOGLE_AUTH_SUCCESS,
    GITHUB_AUTH_SUCCESS,
} from "@authkit/shared";
import type {
    LoginInput,
    UserResponse,
    AuthToastCode,
    RegisterInput,
} from "@authkit/shared";

// local dependencies
import { env } from "../../config/env";
import { google } from "../../lib/google";
import { github } from "../../lib/github";
import { AppError } from "../../lib/app-error";
import { toPublicUser } from "../users/users.service";
import { getAuthUserId } from "../../middleware/require-auth";
import {
    loginUser,
    endSession,
    registerUser,
    createSession,
    rotateSession,
    endAllSessions,
    getCurrentUser,
    findOrCreateOAuthUser,
} from "./auth.service";
import {
    REFRESH_COOKIE,
    setAuthCookies,
    clearAuthCookies,
    GOOGLE_STATE_COOKIE,
    GITHUB_STATE_COOKIE,
    setGithubOAuthState,
    setGoogleOAuthCookies,
    clearGithubOAuthState,
    GOOGLE_VERIFIER_COOKIE,
    clearGoogleOAuthCookies,
} from "./auth.cookies";

const googleClaimsSchema = z.object({
    sub: z.string(),
    email: z.string(),
    email_verified: z.boolean(),
    name: z.string().optional(),
    aud: z.literal(env.GOOGLE_CLIENT_ID),
    iss: z.enum(["https://accounts.google.com", "accounts.google.com"]),
});

const withToast = (path: string, code: AuthToastCode): string =>
    `${path}?${new URLSearchParams({ toast: code })}`;

export const register: RequestHandler = async (req, res) => {
    const user = await registerUser(req.body as RegisterInput);
    const session = await createSession(user.id);

    setAuthCookies(res, session);
    res.status(201).json({ user: toPublicUser(user) } satisfies UserResponse);
};

export const login: RequestHandler = async (req, res) => {
    const user = await loginUser(req.body as LoginInput);
    const session = await createSession(user.id);

    setAuthCookies(res, session);
    res.json({ user: toPublicUser(user) } satisfies UserResponse);
};

export const me: RequestHandler = async (req, res) => {
    const userId = getAuthUserId(req);
    const user = await getCurrentUser(userId);
    res.json({ user: toPublicUser(user) } satisfies UserResponse);
};

export const logout: RequestHandler = async (req, res) => {
    const token = req.cookies[REFRESH_COOKIE] as string | undefined;

    if (token) {
        await endSession(token);
    }

    clearAuthCookies(res);
    res.sendStatus(204);
};

export const logoutAll: RequestHandler = async (req, res) => {
    const userId = getAuthUserId(req);

    await endAllSessions(userId);
    clearAuthCookies(res);
    res.sendStatus(204);
};

export const googleSignIn: RequestHandler = async (_req, res) => {
    const state = generateState();
    const codeVerifier = generateCodeVerifier();
    const url = google.createAuthorizationURL(state, codeVerifier, [
        "openid",
        "email",
        "profile",
    ]);
    url.searchParams.set("prompt", "select_account");

    setGoogleOAuthCookies(res, state, codeVerifier);
    res.redirect(302, url.toString());
};

export const googleCallback: RequestHandler = async (req, res) => {
    const { code, state, error } = req.query;
    const storedState = req.cookies[GOOGLE_STATE_COOKIE] as string | undefined;
    const codeVerifier = req.cookies[GOOGLE_VERIFIER_COOKIE] as
        string | undefined;

    clearGoogleOAuthCookies(res);

    if (error) {
        return res.redirect(302, withToast("/login", OAUTH_ERRORS.cancelled));
    }

    if (
        typeof code !== "string" ||
        typeof state !== "string" ||
        !storedState ||
        !codeVerifier ||
        state !== storedState
    ) {
        return res.redirect(
            302,
            withToast("/login", OAUTH_ERRORS.invalid_state),
        );
    }

    try {
        const tokens = await google.validateAuthorizationCode(
            code,
            codeVerifier,
        );
        const claims = googleClaimsSchema.parse(
            decodeIdToken(tokens.idToken()),
        );

        if (!claims.email_verified) {
            return res.redirect(
                302,
                withToast("/login", OAUTH_ERRORS.email_unverified),
            );
        }

        const { user, created } = await findOrCreateOAuthUser({
            provider: "google",
            providerAccountId: claims.sub,
            email: claims.email,
            name: claims.name,
        });
        const session = await createSession(user.id);

        setAuthCookies(res, session);
        return res.redirect(
            302,
            withToast(
                "/profile",
                created
                    ? GOOGLE_AUTH_SUCCESS.created
                    : GOOGLE_AUTH_SUCCESS.login,
            ),
        );
    } catch (err) {
        if (
            err instanceof AppError &&
            err.code === OAUTH_ERRORS.account_exists
        ) {
            return res.redirect(
                302,
                withToast("/login", OAUTH_ERRORS.account_exists),
            );
        }
        const errName = err instanceof Error ? err.name : "UnknownError";
        const errMsg = err instanceof Error ? err.message : String(err);
        console.error("Google OAuth callback error", errName, errMsg);
        return res.redirect(302, withToast("/login", OAUTH_ERRORS.failed));
    }
};

const githubUserSchema = z.object({
    id: z.number(),
    login: z.string(),
    name: z.string().nullable(),
});

const githubEmailsSchema = z.array(
    z.object({
        email: z.string(),
        primary: z.boolean(),
        verified: z.boolean(),
    }),
);

const fetchGithubProfile = async (
    accessToken: string,
): Promise<{ id: number; email: string | null; name: string }> => {
    const headers = {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "authkit-next-express",
    };

    const [userRes, emailsRes] = await Promise.all([
        fetch("https://api.github.com/user", { headers }),
        fetch("https://api.github.com/user/emails", { headers }),
    ]);

    if (!userRes.ok || !emailsRes.ok) {
        throw new Error("GitHub API request failed");
    }

    const user = githubUserSchema.parse(await userRes.json());
    const emails = githubEmailsSchema.parse(await emailsRes.json());
    const primary = emails.find((e) => e.primary && e.verified);

    return {
        id: user.id,
        email: primary?.email ?? null,
        name: user.name?.trim() || user.login,
    };
};

export const githubSignIn: RequestHandler = async (_req, res) => {
    const state = generateState();
    const url = github.createAuthorizationURL(state, [
        "read:user",
        "user:email",
    ]);
    url.searchParams.set("prompt", "select_account");

    setGithubOAuthState(res, state);
    res.redirect(302, url.toString());
};

export const githubCallback: RequestHandler = async (req, res) => {
    const { code, state, error } = req.query;
    const storedState = req.cookies[GITHUB_STATE_COOKIE] as string | undefined;

    clearGithubOAuthState(res);

    if (error) {
        return res.redirect(302, withToast("/login", OAUTH_ERRORS.cancelled));
    }

    if (
        typeof code !== "string" ||
        typeof state !== "string" ||
        !storedState ||
        state !== storedState
    ) {
        return res.redirect(
            302,
            withToast("/login", OAUTH_ERRORS.invalid_state),
        );
    }

    try {
        const tokens = await github.validateAuthorizationCode(code);
        const profile = await fetchGithubProfile(tokens.accessToken());

        if (!profile.email) {
            return res.redirect(
                302,
                withToast("/login", OAUTH_ERRORS.email_unverified),
            );
        }

        const { user, created } = await findOrCreateOAuthUser({
            provider: "github",
            providerAccountId: String(profile.id),
            email: profile.email,
            name: profile.name,
        });
        const session = await createSession(user.id);

        setAuthCookies(res, session);
        return res.redirect(
            302,
            withToast(
                "/profile",
                created
                    ? GITHUB_AUTH_SUCCESS.created
                    : GITHUB_AUTH_SUCCESS.login,
            ),
        );
    } catch (err) {
        if (
            err instanceof AppError &&
            err.code === OAUTH_ERRORS.account_exists
        ) {
            return res.redirect(
                302,
                withToast("/login", OAUTH_ERRORS.account_exists),
            );
        }
        const errName = err instanceof Error ? err.name : "UnknownError";
        const errMsg = err instanceof Error ? err.message : String(err);
        console.error("GitHub OAuth callback error", errName, errMsg);
        return res.redirect(302, withToast("/login", OAUTH_ERRORS.failed));
    }
};

export const refresh: RequestHandler = async (req, res) => {
    const token = req.cookies[REFRESH_COOKIE] as string | undefined;

    if (!token) {
        throw new AppError(401, "UNAUTHENTICATED", "Missing refresh token");
    }

    try {
        const session = await rotateSession(token);
        setAuthCookies(res, session);
        res.sendStatus(204);
    } catch (err) {
        if (err instanceof AppError && err.status === 401) {
            clearAuthCookies(res);
        }
        throw err;
    }
};
