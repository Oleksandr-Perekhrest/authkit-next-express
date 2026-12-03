// outsource dependencies
import type { AuthToastCode } from "@authkit/shared";
import { OAUTH_ERRORS, AUTH_TOAST_CODES } from "@authkit/shared";

export const toastMessages: Record<
    AuthToastCode,
    { type: "success" | "error"; message: string }
> = {
    google_created: { type: "success", message: "Account created with Google" },
    google_login: { type: "success", message: "Logged in with Google" },
    github_created: { type: "success", message: "Account created with GitHub" },
    github_login: { type: "success", message: "Logged in with GitHub" },
    [OAUTH_ERRORS.failed]: {
        type: "error",
        message: "Sign-in failed. Please try again.",
    },
    [OAUTH_ERRORS.cancelled]: {
        type: "error",
        message: "Sign-in was cancelled.",
    },
    [OAUTH_ERRORS.invalid_state]: {
        type: "error",
        message: "Your sign-in session expired. Please try again.",
    },
    [OAUTH_ERRORS.email_unverified]: {
        type: "error",
        message:
            "Your email address is not verified with this sign-in provider.",
    },
    [OAUTH_ERRORS.account_exists]: {
        type: "error",
        message:
            "This email is already registered with a different sign-in method.",
    },
};

export function isAuthToastCode(value: string | null): value is AuthToastCode {
    return (
        value !== null &&
        (AUTH_TOAST_CODES as readonly string[]).includes(value)
    );
}
