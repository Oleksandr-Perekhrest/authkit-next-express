// outsource dependencies
import { GitHub } from "arctic";

// local dependencies
import { env } from "../config/env";

export const github = new GitHub(
    env.GITHUB_CLIENT_ID,
    env.GITHUB_CLIENT_SECRET,
    env.GITHUB_REDIRECT_URI,
);
