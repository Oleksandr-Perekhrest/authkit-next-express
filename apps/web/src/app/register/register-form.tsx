"use client";

// outsource dependencies
import Link from "next/link";
import { toast } from "sonner";
import { useForm } from "react-hook-form";
import { useRouter } from "next/navigation";
import { registerSchema } from "@authkit/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import type { UserResponse, RegisterInput } from "@authkit/shared";

// local dependencies
import Button from "@/components/button";
import { apiFetch } from "@/lib/api-client";
import TextField from "@/components/text-field";
import { applyApiError } from "@/lib/form-errors";
import { useAuth } from "@/components/auth-provider";
import OAuthSignInButton from "@/components/oauth-sign-in-button";

export default function RegisterForm() {
    const router = useRouter();
    const { setUser } = useAuth();
    const {
        register,
        setError,
        handleSubmit,
        formState: { errors, isSubmitting },
    } = useForm<RegisterInput>({ resolver: zodResolver(registerSchema) });

    async function onSubmit(data: RegisterInput) {
        try {
            const response = await apiFetch<UserResponse>("/auth/register", {
                method: "POST",
                body: JSON.stringify(data),
            });
            setUser(response.user);
            toast.success("Account created");
            router.replace("/profile");
        } catch (err) {
            if (
                !applyApiError(err, setError, {
                    fields: ["name", "email", "password"],
                    codeMap: { EMAIL_TAKEN: "email", RATE_LIMITED: "root" },
                })
            ) {
                toast.error("Something went wrong. Please try again.");
            }
        }
    }

    return (
        <form
            onSubmit={handleSubmit(onSubmit)}
            noValidate
            className="flex flex-col gap-4"
        >
            <TextField
                label="Name"
                id="name"
                type="text"
                autoComplete="name"
                error={errors.name?.message}
                {...register("name", {
                    setValueAs: (value: string) =>
                        value.trim() === "" ? undefined : value,
                })}
            />
            <TextField
                label="Email"
                id="email"
                type="email"
                autoComplete="email"
                error={errors.email?.message}
                {...register("email")}
            />
            <TextField
                label="Password"
                id="password"
                type="password"
                autoComplete="new-password"
                error={errors.password?.message}
                {...register("password")}
            />
            {errors.root && (
                <p
                    role="alert"
                    className="text-sm text-red-600 dark:text-red-400"
                >
                    {errors.root.message}
                </p>
            )}
            <Button type="submit" disabled={isSubmitting} className="w-full">
                {isSubmitting ? "Registering…" : "Register"}
            </Button>
            <div className="flex items-center gap-3">
                <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-700" />
                <span className="text-sm text-neutral-500">or</span>
                <div className="h-px flex-1 bg-neutral-200 dark:bg-neutral-700" />
            </div>
            <div className="flex flex-col gap-2">
                <OAuthSignInButton provider="google" />
                <OAuthSignInButton provider="github" />
            </div>
            <p className="text-center text-sm">
                Already have an account?{" "}
                <Link href="/login" className="underline">
                    Log in
                </Link>
            </p>
        </form>
    );
}
