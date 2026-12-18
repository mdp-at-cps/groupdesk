import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  integer,
  boolean,
  jsonb,
  uuid,
  index,
  uniqueIndex,
  date,
  primaryKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql, relations } from "drizzle-orm";

export const ticketStatus = pgEnum("ticket_status", [
  "open",
  "pending",
  "solved",
  "closed",
]);

export const messageDirection = pgEnum("message_direction", [
  "inbound",
  "outbound",
  "note",
]);

export const agentRole = pgEnum("agent_role", ["agent", "admin"]);

/** P0 is the most urgent; "none" means not triaged yet. */
export const ticketPriority = pgEnum("ticket_priority", ["none", "p0", "p1", "p2", "p3"]);

/* ------------------------------------------------------------------ people */

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    role: agentRole("role").notNull().default("agent"),
    active: boolean("active").notNull().default(true),
    /** When the weekly digest last went out to them; stops double sends. */
    lastDigestAt: timestamp("last_digest_at", { withTimezone: true }),
    /** Email me when I'm assigned, a requester replies on my ticket, or I'm @mentioned. */
    notifyEmail: boolean("notify_email").notNull().default(true),
    /** Their colour theme in the portal; one of THEMES in src/lib/themes.ts. */
    theme: text("theme").notNull().default("simple"),
    /** Their HTML reply signature (src/lib/signature.ts); null means the default block. */
    signature: text("signature"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("agents_email_key").on(sql`lower(${t.email})`)],
);

export const teams = pgTable(
  "teams",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("teams_slug_key").on(t.slug)],
);

export const agentTeams = pgTable(
  "agent_teams",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("agent_teams_key").on(t.agentId, t.teamId)],
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    color: text("color").notNull().default("slate"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("tags_slug_key").on(t.slug)],
);

/* ----------------------------------------------------------------- tickets */

export const ticketNumberSeq = sql`nextval('ticket_number_seq')`;

export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: integer("number").notNull().default(sql`nextval('ticket_number_seq')`),
    subject: text("subject").notNull().default("(no subject)"),
    status: ticketStatus("status").notNull().default("open"),
    priority: ticketPriority("priority").notNull().default("none"),
    requesterEmail: text("requester_email").notNull(),
    requesterName: text("requester_name"),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    gmailThreadId: text("gmail_thread_id"),
    /** Came in through the backfill; reports leave these out by default. */
    imported: boolean("imported").notNull().default(false),
    /** Set when this ticket was merged into another; its page redirects there. */
    mergedIntoId: uuid("merged_into_id"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("tickets_number_key").on(t.number),
    index("tickets_gmail_thread_idx").on(t.gmailThreadId),
    index("tickets_status_idx").on(t.status),
    index("tickets_updated_idx").on(t.updatedAt),
    index("tickets_last_message_idx").on(t.lastMessageAt),
    // Fuzzy search (pg_trgm): typo-tolerant matching on subject and requester.
    index("tickets_subject_trgm_idx").using("gin", t.subject.op("gin_trgm_ops")),
    index("tickets_requester_trgm_idx").using(
      "gin",
      sql`(coalesce(${t.requesterName}, '') || ' ' || ${t.requesterEmail}) gin_trgm_ops`,
    ),
  ],
);

/** A ticket can have several assignees. */
export const ticketAssignees = pgTable(
  "ticket_assignees",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("ticket_assignees_key").on(t.ticketId, t.agentId),
    index("ticket_assignees_agent_idx").on(t.agentId),
  ],
);

export const ticketTags = pgTable(
  "ticket_tags",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    tagId: uuid("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("ticket_tags_key").on(t.ticketId, t.tagId)],
);

/** Per-agent stars: each agent keeps their own starred list. */
export const ticketStars = pgTable(
  "ticket_stars",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("ticket_stars_key").on(t.agentId, t.ticketId),
    index("ticket_stars_ticket_idx").on(t.ticketId),
  ],
);

/* ---------------------------------------------------------------- messages */

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    direction: messageDirection("direction").notNull(),
    /** Gmail API message id. Unique — this is what makes ingestion idempotent. */
    gmailMessageId: text("gmail_message_id"),
    /** RFC 5322 Message-ID header, e.g. <abc@mail.gmail.com>. */
    rfcMessageId: text("rfc_message_id"),
    inReplyTo: text("in_reply_to"),
    references: jsonb("references").$type<string[]>().notNull().default([]),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    toEmails: jsonb("to_emails").$type<string[]>().notNull().default([]),
    ccEmails: jsonb("cc_emails").$type<string[]>().notNull().default([]),
    /** Only ever set on replies sent from the portal; inbound mail has no Bcc. */
    bccEmails: jsonb("bcc_emails").$type<string[]>().notNull().default([]),
    subject: text("subject"),
    bodyText: text("body_text"),
    bodyHtml: text("body_html"),
    /** Set for internal notes and portal replies. */
    authorAgentId: uuid("author_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("messages_gmail_message_id_key").on(t.gmailMessageId),
    uniqueIndex("messages_rfc_message_id_key").on(t.rfcMessageId),
    index("messages_ticket_idx").on(t.ticketId, t.sentAt),
  ],
);

export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    contentType: text("content_type"),
    size: integer("size"),
    blobUrl: text("blob_url").notNull(),
    /** Content-ID of an inline image, without angle brackets; the body refers to it as cid:… */
    contentId: text("content_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("attachments_message_idx").on(t.messageId)],
);

/**
 * Images agents insert into their signatures, kept in R2 under signatures/.
 * The signature HTML points at /api/signature-images/<id>; replies attach the
 * same file inline, and the message's attachment row reuses its key, so these
 * are never deleted.
 */
export const signatureImages = pgTable(
  "signature_images",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    blobUrl: text("blob_url").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("signature_images_agent_idx").on(t.agentId)],
);

/* ------------------------------------------------------------------ events */

/**
 * Satisfaction survey emailed when a ticket is solved. One row per email; the
 * token in its 👍/👎 links is the only credential the requester needs.
 */
export const csatSurveys = pgTable(
  "csat_surveys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    requesterEmail: text("requester_email").notNull(),
    /** Who solved it (null for auto-solve). */
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    /** good | bad; null until they click. */
    rating: text("rating"),
    comment: text("comment"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
  },
  (t) => [index("csat_ticket_idx").on(t.ticketId, t.sentAt)],
);

export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    actorAgentId: uuid("actor_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    /** assigned | unassigned | status | team | tag_added | tag_removed | created | reopened | csat_sent | csat | … */
    kind: text("kind").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("events_ticket_idx").on(t.ticketId, t.createdAt)],
);

/* ------------------------------------------------------------------ photos */

/**
 * Profile photos, keyed by lowercased email, from the Google Workspace
 * directory. `photoUrl` is null when there is no photo; `fetchedAt` decides
 * when to look again.
 */
export const people = pgTable("people", {
  email: text("email").primaryKey(),
  name: text("name"),
  photoUrl: text("photo_url"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/* --------------------------------------------------------------- presence */

/**
 * Who has a ticket open right now, and whether they're writing a reply.
 * Heartbeats ride on the ticket page's existing poll; rows older than ~30s
 * mean the agent left. Created UNLOGGED in the migration: it's disposable.
 */
export const ticketPresence = pgTable(
  "ticket_presence",
  {
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    replying: boolean("replying").notNull().default(false),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("ticket_presence_key").on(t.ticketId, t.agentId)],
);

/* -------------------------------------------------------------- templates */

/** Shared reply templates, inserted from the composer with "/". */
export const templates = pgTable(
  "templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    bodyHtml: text("body_html").notNull(),
    createdBy: uuid("created_by").references(() => agents.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => agents.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("templates_name_idx").on(t.name)],
);

/* ------------------------------------------------------------ saved views */

/** A named list filter (the /tickets query string), per agent. */
export const savedViews = pgTable(
  "saved_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    query: text("query").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saved_views_agent_idx").on(t.agentId, t.position)],
);

/* ---------------------------------------------------------------- spam */

/** Senders marked as spam: new tickets from them are closed on arrival. */
export const blockedSenders = pgTable("blocked_senders", {
  email: text("email").primaryKey(),
  blockedBy: uuid("blocked_by").references(() => agents.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* -------------------------------------------------------------- gmail sync */

/** Single-row table (one connected mailbox), but keyed by email so it can grow. */
export const gmailSync = pgTable("gmail_sync", {
  email: text("email").primaryKey(),
  refreshTokenEnc: text("refresh_token_enc").notNull(),
  labelId: text("label_id"),
  lastHistoryId: text("last_history_id"),
  watchExpiration: timestamp("watch_expiration", { withTimezone: true }),
  lastPushAt: timestamp("last_push_at", { withTimezone: true }),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  lastError: text("last_error"),
  /** Claimed by whichever request runs the opportunistic catch-up sync. */
  lastCatchupAt: timestamp("last_catchup_at", { withTimezone: true }),
  connectedAt: timestamp("connected_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/* --------------------------------------------------------------- relations */

export const ticketRelations = relations(tickets, ({ one, many }) => ({
  assignees: many(ticketAssignees),
  team: one(teams, { fields: [tickets.teamId], references: [teams.id] }),
  messages: many(messages),
  ticketTags: many(ticketTags),
  events: many(events),
}));

export const messageRelations = relations(messages, ({ one, many }) => ({
  ticket: one(tickets, {
    fields: [messages.ticketId],
    references: [tickets.id],
  }),
  author: one(agents, {
    fields: [messages.authorAgentId],
    references: [agents.id],
  }),
  attachments: many(attachments),
}));

export const attachmentRelations = relations(attachments, ({ one }) => ({
  message: one(messages, {
    fields: [attachments.messageId],
    references: [messages.id],
  }),
}));

export const ticketAssigneeRelations = relations(ticketAssignees, ({ one }) => ({
  ticket: one(tickets, {
    fields: [ticketAssignees.ticketId],
    references: [tickets.id],
  }),
  agent: one(agents, { fields: [ticketAssignees.agentId], references: [agents.id] }),
}));

export const ticketTagRelations = relations(ticketTags, ({ one }) => ({
  ticket: one(tickets, {
    fields: [ticketTags.ticketId],
    references: [tickets.id],
  }),
  tag: one(tags, { fields: [ticketTags.tagId], references: [tags.id] }),
}));

export const eventRelations = relations(events, ({ one }) => ({
  ticket: one(tickets, { fields: [events.ticketId], references: [tickets.id] }),
  actor: one(agents, {
    fields: [events.actorAgentId],
    references: [agents.id],
  }),
}));

export const agentRelations = relations(agents, ({ many }) => ({
  agentTeams: many(agentTeams),
}));

export const agentTeamRelations = relations(agentTeams, ({ one }) => ({
  agent: one(agents, { fields: [agentTeams.agentId], references: [agents.id] }),
  team: one(teams, { fields: [agentTeams.teamId], references: [teams.id] }),
}));

export type Ticket = typeof tickets.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Agent = typeof agents.$inferSelect;
export type Team = typeof teams.$inferSelect;
export type Tag = typeof tags.$inferSelect;
export type TicketEvent = typeof events.$inferSelect;
export type GmailSync = typeof gmailSync.$inferSelect;
export type Template = typeof templates.$inferSelect;
export type SavedView = typeof savedViews.$inferSelect;
export type TicketPriority = (typeof ticketPriority.enumValues)[number];
export type TicketStatus = (typeof ticketStatus.enumValues)[number];

/* ------------------------------------------------------------ task manager */

/**
 * Projects group tasks. Only members can see a project and its tasks; whoever
 * creates one is its first member, and a project always keeps at least one.
 */
export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  createdById: uuid("created_by_id").references(() => agents.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.agentId] }), index("project_members_agent_idx").on(t.agentId)],
);

/** Headings a project's tasks are organised under, in `position` order. */
export const projectSections = pgTable(
  "project_sections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    position: integer("position").notNull().default(0),
  },
  (t) => [index("project_sections_project_idx").on(t.projectId)],
);

/**
 * A task, or (with parentId) a subtask. Subtasks live in their parent's
 * project. A task outside any project is visible to whoever created it and
 * whoever it's assigned to.
 */
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    sectionId: uuid("section_id").references(() => projectSections.id, { onDelete: "set null" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => tasks.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    assigneeId: uuid("assignee_id").references(() => agents.id, { onDelete: "set null" }),
    dueDate: date("due_date"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    position: integer("position").notNull().default(0),
    createdById: uuid("created_by_id").references(() => agents.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("tasks_project_idx").on(t.projectId),
    index("tasks_assignee_idx").on(t.assigneeId),
    index("tasks_parent_idx").on(t.parentId),
  ],
);

/**
 * An agent's own saved task filter: a name and the filter's query string
 * (src/lib/task-filters.ts), listed in their Task Manager sidebar.
 */
export const taskFilters = pgTable(
  "task_filters",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    query: text("query").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("task_filters_agent_idx").on(t.agentId)],
);

export type Project = typeof projects.$inferSelect;
export type ProjectSection = typeof projectSections.$inferSelect;
export type Task = typeof tasks.$inferSelect;

/* ----------------------------------------------------------- app settings */

/** Team-wide settings changed from Admin → Settings, one row per key. */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => agents.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
