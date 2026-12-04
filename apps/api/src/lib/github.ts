// outsource dependencies
import { z } from "zod";
import { GitHub } from "arctic";

// local dependencies
import { env } from "../config/env";

export const github = new GitHub(
    env.GITHUB_CLIENT_ID,
    env.GITHUB_CLIENT_SECRET,
    env.GITHUB_REDIRECT_URI,
);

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

export const fetchGithubProfile = async (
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
