// Better Auth's OAuth provider tables: open-bot as an authorization server, so ChatGPT can act for
// the owner through `/api/mcp`. Not the integrations `oauth_clients` table, which holds open-bot's
// own OAuth apps for signing in to Google or an MCP server.
// The shapes follow the `jwt()` and `mcp()` plugins (`@better-auth/oauth-provider`); Better Auth
// checks them against its own schema when it starts.
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { session, user } from "./auth";

const at = (name: string) => timestamp(name, { withTimezone: true });

/** The keys access tokens are signed with; `/api/auth/jwks` publishes the public halves. */
export const jwks = pgTable("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: at("created_at").notNull(),
  expiresAt: at("expires_at"),
  alg: text("alg"),
  crv: text("crv"),
});

/** A client that may ask the owner for access: only ChatGPT, discovered from its metadata URL. */
export const oauthProviderClient = pgTable(
  "oauth_provider_client",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("client_credentials_scopes").array().default([]),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    createdAt: at("created_at"),
    updatedAt: at("updated_at"),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean("backchannel_logout_session_required"),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
  },
  (table) => [index("oauth_provider_client_user_idx").on(table.userId)],
);

/** A protected resource tokens can be bound to: `/api/mcp`. */
export const oauthProviderResource = pgTable("oauth_provider_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean("dpop_bound_access_tokens_required").default(false),
  disabled: boolean("disabled").default(false),
  createdAt: at("created_at"),
  updatedAt: at("updated_at"),
  policyVersion: integer("policy_version").default(1),
  metadata: jsonb("metadata"),
});

/** Which resources a client may ask tokens for. */
export const oauthProviderClientResource = pgTable(
  "oauth_provider_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthProviderClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthProviderResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: at("created_at"),
  },
  (table) => [
    uniqueIndex("oauth_provider_client_resource_unique").on(table.clientId, table.resourceId),
    index("oauth_provider_client_resource_resource_idx").on(table.resourceId),
  ],
);

/** Refresh tokens, stored hashed; rotated on every use. */
export const oauthProviderRefreshToken = pgTable(
  "oauth_provider_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthProviderClient.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: at("expires_at"),
    createdAt: at("created_at"),
    revoked: at("revoked"),
    rotatedAt: at("rotated_at"),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: at("rotation_replay_expires_at"),
    authTime: at("auth_time"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [
    index("oauth_provider_refresh_token_client_idx").on(table.clientId),
    index("oauth_provider_refresh_token_session_idx").on(table.sessionId),
    index("oauth_provider_refresh_token_user_idx").on(table.userId),
    index("oauth_provider_refresh_token_code_idx").on(table.authorizationCodeId),
  ],
);

/** Opaque access tokens and the records of JWT ones (resource-bound tokens are JWTs). */
export const oauthProviderAccessToken = pgTable(
  "oauth_provider_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthProviderClient.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => oauthProviderRefreshToken.id, {
      onDelete: "cascade",
    }),
    expiresAt: at("expires_at"),
    createdAt: at("created_at"),
    revoked: at("revoked"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [
    index("oauth_provider_access_token_client_idx").on(table.clientId),
    index("oauth_provider_access_token_session_idx").on(table.sessionId),
    index("oauth_provider_access_token_user_idx").on(table.userId),
    index("oauth_provider_access_token_code_idx").on(table.authorizationCodeId),
    index("oauth_provider_access_token_refresh_idx").on(table.refreshId),
  ],
);

/** What the owner allowed a client to do. Without one, `/api/mcp` refuses the client's tokens. */
export const oauthProviderConsent = pgTable(
  "oauth_provider_consent",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthProviderClient.clientId, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: at("created_at"),
    updatedAt: at("updated_at"),
  },
  (table) => [
    index("oauth_provider_consent_client_idx").on(table.clientId),
    index("oauth_provider_consent_user_idx").on(table.userId),
  ],
);

/** Client assertions already used, so one can't be replayed (private_key_jwt clients). */
export const oauthProviderClientAssertion = pgTable("oauth_provider_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: at("expires_at").notNull(),
});
