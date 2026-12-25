CREATE TABLE "players" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "players_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"key_hash" text NOT NULL,
	"uid" text NOT NULL,
	"utc_offset" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone,
	"verify_code" text,
	"verify_expires_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"sharing" text[] DEFAULT '{}'::text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wish_pulls" (
	"player_id" integer NOT NULL,
	"pull_id" bigint NOT NULL,
	"gacha_type" smallint NOT NULL,
	"rarity" smallint NOT NULL,
	"item_id" integer,
	"item_type" text,
	"item_name" text NOT NULL,
	"time" timestamp NOT NULL,
	CONSTRAINT "wish_pulls_player_id_pull_id_pk" PRIMARY KEY("player_id","pull_id")
);
--> statement-breakpoint
ALTER TABLE "wish_pulls" ADD CONSTRAINT "wish_pulls_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "players_key_uid" ON "players" USING btree ("key_hash","uid");--> statement-breakpoint
CREATE UNIQUE INDEX "players_verified_uid" ON "players" USING btree ("uid") WHERE "players"."verified_at" is not null;