-- CreateEnum
CREATE TYPE "TranslationEngineType" AS ENUM ('MT', 'LLM');

-- CreateEnum
CREATE TYPE "MtModelStatus" AS ENUM ('INSTALLING', 'INSTALLED', 'FAILED', 'MISSING');

-- CreateEnum
CREATE TYPE "TranslationJobStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TranslationUnitStatus" AS ENUM ('PENDING', 'DONE', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TmOrigin" AS ENUM ('IMPORT', 'MANUAL', 'JOB');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "UsageKind" ADD VALUE 'TRANSLATION';
ALTER TYPE "UsageKind" ADD VALUE 'AI_TRANSLATION';

-- AlterTable
ALTER TABLE "usage_records" ADD COLUMN     "characters" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "segments" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "words" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "mt_models" (
    "id" VARCHAR(120) NOT NULL,
    "family" VARCHAR(40) NOT NULL,
    "display_name" VARCHAR(160) NOT NULL,
    "repo" VARCHAR(200) NOT NULL,
    "revision" VARCHAR(80),
    "version" INTEGER NOT NULL DEFAULT 1,
    "license" VARCHAR(80),
    "commercial_use" BOOLEAN,
    "license_acknowledged_at" TIMESTAMPTZ(3),
    "license_acknowledged_by_id" UUID,
    "languages" TEXT[],
    "pairs" JSONB,
    "size_bytes" BIGINT,
    "status" "MtModelStatus" NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT false,
    "error" VARCHAR(1000),
    "ai_model_id" UUID,
    "installed_at" TIMESTAMPTZ(3),
    "last_synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "mt_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_routes" (
    "id" UUID NOT NULL,
    "organization_id" UUID,
    "source_lang" VARCHAR(20) NOT NULL,
    "target_lang" VARCHAR(20) NOT NULL,
    "engine" "TranslationEngineType" NOT NULL,
    "model" VARCHAR(200),
    "priority" INTEGER NOT NULL DEFAULT 100,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "translation_routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_settings" (
    "organization_id" UUID NOT NULL,
    "default_engine" VARCHAR(10) NOT NULL DEFAULT 'auto',
    "default_llm_model_id" UUID,
    "formality" VARCHAR(10) NOT NULL DEFAULT 'default',
    "style_guide" TEXT,
    "instructions" TEXT,
    "cache_enabled" BOOLEAN NOT NULL DEFAULT true,
    "cache_ttl_days" INTEGER NOT NULL DEFAULT 30,
    "job_retention_days" INTEGER NOT NULL DEFAULT 30,
    "webhook_url" VARCHAR(500),
    "encrypted_webhook_secret" TEXT,
    "webhook_secret_hint" VARCHAR(8),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "translation_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "glossaries" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "source_lang" VARCHAR(20) NOT NULL,
    "target_lang" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "glossaries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "glossary_terms" (
    "id" UUID NOT NULL,
    "glossary_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source_term" VARCHAR(300) NOT NULL,
    "target_term" VARCHAR(300) NOT NULL,
    "case_sensitive" BOOLEAN NOT NULL DEFAULT false,
    "do_not_translate" BOOLEAN NOT NULL DEFAULT false,
    "notes" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "glossary_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_memory" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "source_lang" VARCHAR(20) NOT NULL,
    "target_lang" VARCHAR(20) NOT NULL,
    "source_text" TEXT NOT NULL,
    "target_text" TEXT NOT NULL,
    "source_hash" VARCHAR(64) NOT NULL,
    "domain" VARCHAR(100),
    "origin" "TmOrigin" NOT NULL,
    "usage_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "translation_memory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_cache" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "key_hash" VARCHAR(64) NOT NULL,
    "model" VARCHAR(200) NOT NULL,
    "model_version" VARCHAR(80),
    "source_lang" VARCHAR(20) NOT NULL,
    "target_lang" VARCHAR(20) NOT NULL,
    "translation" TEXT NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_hit_at" TIMESTAMPTZ(3),

    CONSTRAINT "translation_cache_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_jobs" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_by_user_id" UUID,
    "api_key_id" UUID,
    "source" "RequestSource" NOT NULL,
    "status" "TranslationJobStatus" NOT NULL DEFAULT 'QUEUED',
    "engine" VARCHAR(10) NOT NULL,
    "model" VARCHAR(200),
    "source_lang" VARCHAR(20),
    "target_langs" TEXT[],
    "options" JSONB NOT NULL DEFAULT '{}',
    "external_id" VARCHAR(200),
    "idempotency_key" VARCHAR(128),
    "total_units" INTEGER NOT NULL,
    "done_units" INTEGER NOT NULL DEFAULT 0,
    "failed_units" INTEGER NOT NULL DEFAULT 0,
    "cached_units" INTEGER NOT NULL DEFAULT 0,
    "segment_count" INTEGER NOT NULL,
    "source_characters" INTEGER NOT NULL,
    "source_words" INTEGER NOT NULL,
    "callback_url" VARCHAR(500),
    "encrypted_callback_secret" TEXT,
    "callback_status" VARCHAR(20),
    "callback_attempts" INTEGER NOT NULL DEFAULT 0,
    "callback_error" VARCHAR(500),
    "error_code" VARCHAR(64),
    "error_message" VARCHAR(1000),
    "purged_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "translation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_job_segments" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "segment_id" VARCHAR(200) NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "detected_lang" VARCHAR(20),

    CONSTRAINT "translation_job_segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_units" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "segment_row_id" UUID NOT NULL,
    "target_lang" VARCHAR(20) NOT NULL,
    "status" "TranslationUnitStatus" NOT NULL DEFAULT 'PENDING',
    "translation" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "engine" "TranslationEngineType",
    "model" VARCHAR(200),
    "model_version" VARCHAR(80),
    "cached" BOOLEAN NOT NULL DEFAULT false,
    "validation" JSONB,
    "error_code" VARCHAR(64),
    "error_message" VARCHAR(500),
    "duration_ms" INTEGER,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "translation_units_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "translation_routes_organization_id_idx" ON "translation_routes"("organization_id");

-- CreateIndex
CREATE INDEX "glossaries_organization_id_idx" ON "glossaries"("organization_id");

-- CreateIndex
CREATE INDEX "glossary_terms_organization_id_idx" ON "glossary_terms"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "glossary_terms_glossary_id_source_term_key" ON "glossary_terms"("glossary_id", "source_term");

-- CreateIndex
CREATE INDEX "tm_source_text_trgm_idx" ON "translation_memory" USING GIN ("source_text" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "translation_memory_organization_id_source_lang_target_lang__key" ON "translation_memory"("organization_id", "source_lang", "target_lang", "source_hash");

-- CreateIndex
CREATE INDEX "translation_cache_created_at_idx" ON "translation_cache"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "translation_cache_organization_id_key_hash_key" ON "translation_cache"("organization_id", "key_hash");

-- CreateIndex
CREATE INDEX "translation_jobs_organization_id_created_at_idx" ON "translation_jobs"("organization_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "translation_jobs_status_updated_at_idx" ON "translation_jobs"("status", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "translation_jobs_organization_id_idempotency_key_key" ON "translation_jobs"("organization_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "translation_job_segments_job_id_position_idx" ON "translation_job_segments"("job_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "translation_job_segments_job_id_segment_id_key" ON "translation_job_segments"("job_id", "segment_id");

-- CreateIndex
CREATE INDEX "translation_units_job_id_status_target_lang_idx" ON "translation_units"("job_id", "status", "target_lang");

-- CreateIndex
CREATE UNIQUE INDEX "translation_units_segment_row_id_target_lang_key" ON "translation_units"("segment_row_id", "target_lang");

-- CreateIndex
CREATE INDEX "usage_records_organization_id_kind_created_at_idx" ON "usage_records"("organization_id", "kind", "created_at");

-- AddForeignKey
ALTER TABLE "mt_models" ADD CONSTRAINT "mt_models_ai_model_id_fkey" FOREIGN KEY ("ai_model_id") REFERENCES "ai_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_routes" ADD CONSTRAINT "translation_routes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_settings" ADD CONSTRAINT "translation_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_settings" ADD CONSTRAINT "translation_settings_default_llm_model_id_fkey" FOREIGN KEY ("default_llm_model_id") REFERENCES "ai_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "glossaries" ADD CONSTRAINT "glossaries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "glossary_terms" ADD CONSTRAINT "glossary_terms_glossary_id_fkey" FOREIGN KEY ("glossary_id") REFERENCES "glossaries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "glossary_terms" ADD CONSTRAINT "glossary_terms_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_memory" ADD CONSTRAINT "translation_memory_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_cache" ADD CONSTRAINT "translation_cache_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_jobs" ADD CONSTRAINT "translation_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_jobs" ADD CONSTRAINT "translation_jobs_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_jobs" ADD CONSTRAINT "translation_jobs_api_key_id_fkey" FOREIGN KEY ("api_key_id") REFERENCES "api_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_job_segments" ADD CONSTRAINT "translation_job_segments_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "translation_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_units" ADD CONSTRAINT "translation_units_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "translation_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_units" ADD CONSTRAINT "translation_units_segment_row_id_fkey" FOREIGN KEY ("segment_row_id") REFERENCES "translation_job_segments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
