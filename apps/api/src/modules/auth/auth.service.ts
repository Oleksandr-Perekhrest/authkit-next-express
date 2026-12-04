// outsource dependencies
import { randomUUID } from "node:crypto";
import { OAUTH_ERRORS } from "@authkit/shared";
import type { LoginInput, RegisterInput } from "@authkit/shared";

// local dependencies
import { prisma } from "../../db/prisma";
import { AppError } from "../../lib/app-error";
import { publicUserSelect } from "../users/users.service";
import { hashPassword, verifyPassword } from "../../lib/password";
import type { Prisma, AuthProvider } from "../../generated/prisma/client";
import {
    signAccessToken,
    hashRefreshToken,
    generateRefreshToken,
    REFRESH_TOKEN_TTL_SECONDS,
    REFRESH_REUSE_LEEWAY_SECONDS,
} from "../../lib/tokens";

// Precomputed once so a login attempt for an unknown email still awaits argon2.verify,
// keeping the response time indistinguishable from a wrong-password attempt on a known account.
const dummyHash = hashPassword("dummy-password-for-timing");

export type Session = { accessToken: string; refreshToken: string };

export const registerUser = async ({
    email,
    password,
    name,
}: RegisterInput) => {
    const existing = await prisma.user.findUnique({
        where: { email },
        select: { id: true },
    });

    if (existing) {
        throw new AppError(409, "EMAIL_TAKEN", "Email is already registered");
    }

    const passwordHash = await hashPassword(password);

    return prisma.user.create({
        data: { email, name, passwordHash },
        select: publicUserSelect,
    });
};

export const loginUser = async ({ email, password }: LoginInput) => {
    const user = await prisma.user.findUnique({
        where: { email },
        select: { ...publicUserSelect, passwordHash: true },
    });

    const isValid = await verifyPassword(
        user?.passwordHash ?? (await dummyHash),
        password,
    );

    if (!user?.passwordHash || !isValid) {
        throw new AppError(
            401,
            "INVALID_CREDENTIALS",
            "Invalid email or password",
        );
    }

    const { passwordHash, ...publicUser } = user;

    return publicUser;
};

export const getCurrentUser = async (userId: string) => {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: publicUserSelect,
    });

    if (!user) {
        throw new AppError(
            401,
            "UNAUTHENTICATED",
            "User account no longer exists",
        );
    }

    return user;
};

const issueSession = async (
    tx: Prisma.TransactionClient,
    userId: string,
    familyId: string,
): Promise<Session> => {
    const { token, tokenHash } = generateRefreshToken();

    await tx.refreshToken.create({
        data: {
            userId,
            tokenHash,
            familyId,
            expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
        },
    });

    const accessToken = await signAccessToken(userId);

    return { accessToken, refreshToken: token };
};

export const createSession = (userId: string): Promise<Session> =>
    prisma.$transaction((tx) => issueSession(tx, userId, randomUUID()));

export const endSession = async (refreshToken: string): Promise<void> => {
    const tokenHash = hashRefreshToken(refreshToken);
    const row = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        select: { familyId: true },
    });

    if (row) {
        await prisma.refreshToken.deleteMany({
            where: { familyId: row.familyId },
        });
    }
};

export const endAllSessions = async (userId: string): Promise<void> => {
    await prisma.refreshToken.deleteMany({ where: { userId } });
};

// Revoked rows are kept until they expire because reuse detection needs them.
export const deleteExpiredRefreshTokens = async (): Promise<number> => {
    const { count } = await prisma.refreshToken.deleteMany({
        where: { expiresAt: { lt: new Date() } },
    });
    return count;
};

export type OAuthUserInput = {
    provider: AuthProvider;
    providerAccountId: string;
    email: string;
    name?: string;
};

export const findOrCreateOAuthUser = async ({
    provider,
    providerAccountId,
    email,
    name,
}: OAuthUserInput) => {
    const normalizedEmail = email.trim().toLowerCase();
    const now = new Date();

    const account = await prisma.account.findUnique({
        where: {
            provider_providerAccountId: {
                provider,
                providerAccountId,
            },
        },
        select: {
            user: { select: { ...publicUserSelect, emailVerified: true } },
        },
    });

    if (account) {
        const { emailVerified, ...user } = account.user;
        if (emailVerified === null) {
            await prisma.user.update({
                where: { id: user.id },
                data: { emailVerified: now },
            });
        }
        return { user, created: false };
    }

    const existing = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        select: { id: true },
    });

    if (existing) {
        throw new AppError(
            409,
            OAUTH_ERRORS.account_exists,
            "An account with this email already exists",
        );
    }

    const trimmedName = name?.trim().slice(0, 100) ?? "";

    const user = await prisma.user.create({
        data: {
            email: normalizedEmail,
            name: trimmedName || null,
            emailVerified: now,
            accounts: {
                create: { provider, providerAccountId },
            },
        },
        select: publicUserSelect,
    });
    return { user, created: true };
};

export const rotateSession = async (refreshToken: string): Promise<Session> => {
    const tokenHash = hashRefreshToken(refreshToken);
    const now = new Date();

    const row = await prisma.refreshToken.findUnique({ where: { tokenHash } });

    if (!row || row.expiresAt <= now) {
        throw new AppError(
            401,
            "UNAUTHENTICATED",
            "Refresh token is invalid or expired",
        );
    }

    if (row.revokedAt !== null) {
        const activeCount = await prisma.refreshToken.count({
            where: {
                familyId: row.familyId,
                revokedAt: null,
                expiresAt: { gt: now },
            },
        });

        if (activeCount === 0) {
            throw new AppError(401, "UNAUTHENTICATED", "Session has ended");
        }

        const revokedAgeMs = now.getTime() - row.revokedAt.getTime();

        if (revokedAgeMs < REFRESH_REUSE_LEEWAY_SECONDS * 1000) {
            throw new AppError(
                409,
                "REFRESH_CONFLICT",
                "Refresh token already used",
            );
        }

        // Family revocation runs outside a transaction intentionally: the request will throw 401
        // below, and any write inside that transaction would be rolled back, leaving the family active.
        await prisma.refreshToken.updateMany({
            where: { familyId: row.familyId, revokedAt: null },
            data: { revokedAt: now },
        });
        console.warn("Refresh token reuse detected", {
            userId: row.userId,
            familyId: row.familyId,
        });
        throw new AppError(
            401,
            "UNAUTHENTICATED",
            "Refresh token reuse detected",
        );
    }

    return prisma.$transaction(async (tx) => {
        const { count } = await tx.refreshToken.updateMany({
            where: { id: row.id, revokedAt: null },
            data: { revokedAt: now },
        });

        if (count !== 1) {
            throw new AppError(
                409,
                "REFRESH_CONFLICT",
                "Refresh token already used",
            );
        }

        return issueSession(tx, row.userId, row.familyId);
    });
};
