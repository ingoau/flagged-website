import { betterAuth } from "better-auth";
import { genericOAuth } from "better-auth/plugins";
import { env } from "cloudflare:workers";

function createAuth() {
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    user: {
      additionalFields: {
        slack_id: {
          type: "string",
          input: false,
          required: true,
        },
      },
    },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: "hca",
            clientId: env.HCA_CLIENT_ID,
            clientSecret: env.HCA_CLIENT_SECRET,
            discoveryUrl:
              "https://auth.hackclub.com/.well-known/openid-configuration",
            scopes: ["openid", "profile", "slack_id"],
            mapProfileToUser: async (profile) => {
              return {
                ...profile,
                email: profile.id,
              };
            },
          },
        ],
      }),
    ],
  });
}

let auth: ReturnType<typeof createAuth> | undefined;

// Created on first use so the Worker's env is read at request time.
export function getAuth() {
  auth ??= createAuth();
  return auth;
}
