/**
 * Cloudflare D1 辅助工具：按需幂等建表与 clash_control JSON 配置读写
 */

export async function ensureGuestbookTable(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(`
      CREATE TABLE IF NOT EXISTS guestbook_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        parent_id INTEGER DEFAULT NULL,
        nickname TEXT NOT NULL,
        content TEXT NOT NULL,
        avatar TEXT DEFAULT '',
        likes INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL,
        ip TEXT DEFAULT ''
      )
    `)
      .run();
    await db
      .prepare("CREATE INDEX IF NOT EXISTS idx_guestbook_parent ON guestbook_messages(parent_id)")
      .run();
    await db
      .prepare(
        "CREATE INDEX IF NOT EXISTS idx_guestbook_created ON guestbook_messages(created_at DESC)",
      )
      .run();
  } catch {
    // ignore if table/index already exists
  }
}

export async function ensureReciteSyncTable(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(`
      CREATE TABLE IF NOT EXISTS recite_sync (
        key TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
      .run();
  } catch {
    // ignore if table already exists
  }
}

export async function getClashPayloadJson<T>(
  db: D1Database | undefined,
  id: string,
): Promise<{ data: T; updatedAt?: string } | null> {
  if (!db) return null;
  try {
    const row = await db
      .prepare("SELECT payload, updated_at FROM clash_control WHERE id = ?")
      .bind(id)
      .first<{ payload?: string; updated_at?: string }>();
    if (!row?.payload) return null;
    const data = JSON.parse(row.payload) as T;
    return { data, updatedAt: row.updated_at };
  } catch {
    return null;
  }
}

export async function setClashPayloadJson(
  db: D1Database | undefined,
  id: string,
  payload: unknown,
): Promise<void> {
  if (!db) return;
  await db
    .prepare(
      "INSERT OR REPLACE INTO clash_control (id, payload, updated_at) VALUES (?, ?, datetime('now'))",
    )
    .bind(id, JSON.stringify(payload))
    .run();
}

const PAN_PRESET_SEED_KEY = "seeded_presets_v1";

const PAN_PRESET_FILES = [
  {
    id: "preset_cmfa_2_11_36",
    name: "cmfa-2.11.36-meta-arm64-v8a-release.apk",
    size: 47605350,
    mime_type: "application/vnd.android.package-archive",
    category: "software",
    visibility: "public",
    storage_tier: "external_link",
    asset_url:
      "https://github.com/MetaCubeX/ClashMetaForAndroid/releases/download/v2.11.36/cmfa-2.11.36-meta-arm64-v8a-release.apk",
    note: "Clash Meta For Android v2.11.36 (arm64-v8a 官方版)",
  },
  {
    id: "preset_cfma_latest",
    name: "cfma_latest.apk",
    size: 48758784,
    mime_type: "application/vnd.android.package-archive",
    category: "software",
    visibility: "public",
    storage_tier: "external_link",
    asset_url: "https://github.com/chn-youbai/web-cenj/releases/download/v_media/cfma_latest.apk",
    note: "CFMA 安卓客户端通用版（官网高速直连）",
  },
  {
    id: "preset_clash_verge_x64",
    name: "Clash.Verge_x64_setup.exe",
    size: 47081062,
    mime_type: "application/octet-stream",
    category: "software",
    visibility: "public",
    storage_tier: "external_link",
    asset_url:
      "https://github.com/chn-youbai/web-cenj/releases/download/v_media/Clash.Verge_x64_setup.exe",
    note: "Clash Verge Windows x64 安装包",
  },
] as const;

const panReadyDbs = new WeakMap<object, Promise<void>>();

export async function ensurePanTables(db: D1Database): Promise<void> {
  const existing = panReadyDbs.get(db);
  if (existing) {
    return existing;
  }
  const initPromise = initPanTablesOnce(db).catch((err) => {
    panReadyDbs.delete(db);
    throw err;
  });
  panReadyDbs.set(db, initPromise);
  return initPromise;
}

async function initPanTablesOnce(db: D1Database): Promise<void> {
  try {
    await Promise.all([
      db
        .prepare(`
      CREATE TABLE IF NOT EXISTS pan_files (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        size INTEGER NOT NULL DEFAULT 0,
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        category TEXT NOT NULL DEFAULT 'other',
        visibility TEXT NOT NULL DEFAULT 'public',
        storage_tier TEXT NOT NULL DEFAULT 'cf_d1',
        folder_path TEXT NOT NULL DEFAULT '',
        asset_url TEXT NOT NULL DEFAULT '',
        asset_id INTEGER DEFAULT NULL,
        chunks_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '',
        downloads INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
        .run(),
      db
        .prepare(`
      CREATE TABLE IF NOT EXISTS pan_blobs (
        file_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (file_id, chunk_index)
      )
    `)
        .run(),
      db
        .prepare(`
      CREATE TABLE IF NOT EXISTS pan_folders (
        visibility TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (visibility, path)
      )
    `)
        .run(),
      db
        .prepare(`
      CREATE TABLE IF NOT EXISTS pan_api_keys (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL DEFAULT '',
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        can_read INTEGER NOT NULL DEFAULT 1,
        can_write INTEGER NOT NULL DEFAULT 1,
        can_delete INTEGER NOT NULL DEFAULT 0,
        can_private INTEGER NOT NULL DEFAULT 0,
        allowed_origins TEXT NOT NULL DEFAULT '',
        expires_at INTEGER DEFAULT NULL,
        revoked INTEGER NOT NULL DEFAULT 0,
        use_count INTEGER NOT NULL DEFAULT 0,
        last_used_at INTEGER DEFAULT NULL,
        created_at INTEGER NOT NULL
      )
    `)
        .run(),
      db
        .prepare(`
      CREATE TABLE IF NOT EXISTS pan_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `)
        .run(),
    ]);

    try {
      await db
        .prepare("ALTER TABLE pan_files ADD COLUMN folder_path TEXT NOT NULL DEFAULT ''")
        .run();
    } catch {
      // column already exists
    }

    const [, , , seeded] = await Promise.all([
      db
        .prepare(
          "CREATE INDEX IF NOT EXISTS idx_pan_files_vis_created ON pan_files(visibility, created_at DESC)",
        )
        .run(),
      db
        .prepare(
          "CREATE INDEX IF NOT EXISTS idx_pan_files_vis_folder ON pan_files(visibility, folder_path, name)",
        )
        .run(),
      db
        .prepare("CREATE INDEX IF NOT EXISTS idx_pan_api_keys_hash ON pan_api_keys(key_hash)")
        .run(),
      db
        .prepare("SELECT value FROM pan_meta WHERE key = ?")
        .bind(PAN_PRESET_SEED_KEY)
        .first<{ value?: string }>(),
    ]);

    if (!seeded?.value) {
      const now = Date.now();
      for (let i = 0; i < PAN_PRESET_FILES.length; i++) {
        const item = PAN_PRESET_FILES[i];
        if (!item) continue;
        const ts = now - (PAN_PRESET_FILES.length - i) * 1000;
        await db
          .prepare(`
            INSERT OR IGNORE INTO pan_files
              (id, name, size, mime_type, category, visibility, storage_tier, asset_url, asset_id, chunks_json, note, downloads, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '[]', ?, 0, ?, ?)
          `)
          .bind(
            item.id,
            item.name,
            item.size,
            item.mime_type,
            item.category,
            item.visibility,
            item.storage_tier,
            item.asset_url,
            item.note,
            ts,
            ts,
          )
          .run();
      }
      await db
        .prepare("INSERT OR REPLACE INTO pan_meta (key, value) VALUES (?, ?)")
        .bind(PAN_PRESET_SEED_KEY, String(now))
        .run();
    }
  } catch (err) {
    console.error("ensurePanTables error:", err);
  }
}

const panClipsReadyDbs = new WeakMap<object, Promise<void>>();

export async function ensurePanClipsTable(db: D1Database): Promise<void> {
  const existing = panClipsReadyDbs.get(db);
  if (existing) {
    return existing;
  }
  const initPromise = initPanClipsTableOnce(db).catch((err) => {
    panClipsReadyDbs.delete(db);
    throw err;
  });
  panClipsReadyDbs.set(db, initPromise);
  return initPromise;
}

async function initPanClipsTableOnce(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(`
      CREATE TABLE IF NOT EXISTS pan_clips (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'text',
        content TEXT NOT NULL DEFAULT '',
        image_data BLOB DEFAULT NULL,
        image_mime TEXT NOT NULL DEFAULT '',
        image_size INTEGER NOT NULL DEFAULT 0,
        visibility TEXT NOT NULL DEFAULT 'public',
        burn_after_read INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )
    `)
      .run();

    await db
      .prepare(
        "CREATE INDEX IF NOT EXISTS idx_pan_clips_exp_created ON pan_clips(expires_at, created_at DESC)",
      )
      .run();
  } catch (err) {
    console.error("ensurePanClipsTable error:", err);
  }
}

const GALLERY_MIGRATE_KEY = "migrated_legacy_videos_v1";

export async function ensureGalleryTables(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(`
      CREATE TABLE IF NOT EXISTS media_items (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'photo',
        title TEXT NOT NULL,
        album TEXT NOT NULL DEFAULT '默认相册',
        description TEXT NOT NULL DEFAULT '',
        visibility TEXT NOT NULL DEFAULT 'public',
        storage_tier TEXT NOT NULL DEFAULT 'cf_d1',
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        file_size INTEGER NOT NULL DEFAULT 0,
        width INTEGER NOT NULL DEFAULT 0,
        height INTEGER NOT NULL DEFAULT 0,
        duration INTEGER NOT NULL DEFAULT 0,
        asset_url TEXT NOT NULL DEFAULT '',
        asset_id INTEGER DEFAULT NULL,
        chunks_json TEXT NOT NULL DEFAULT '[]',
        has_thumb INTEGER NOT NULL DEFAULT 0,
        poster_url TEXT NOT NULL DEFAULT '',
        downloads INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
      .run();

    await db
      .prepare(
        "CREATE INDEX IF NOT EXISTS idx_media_items_vis_created ON media_items(visibility, created_at DESC)",
      )
      .run();

    await db
      .prepare(`
      CREATE TABLE IF NOT EXISTS media_blobs (
        media_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (media_id, chunk_index)
      )
    `)
      .run();

    await db
      .prepare(`
      CREATE TABLE IF NOT EXISTS media_thumbs (
        media_id TEXT PRIMARY KEY,
        mime_type TEXT NOT NULL DEFAULT 'image/webp',
        data BLOB NOT NULL
      )
    `)
      .run();

    await db
      .prepare(`
      CREATE TABLE IF NOT EXISTS media_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `)
      .run();

    const migrated = await db
      .prepare("SELECT value FROM media_meta WHERE key = ?")
      .bind(GALLERY_MIGRATE_KEY)
      .first<{ value?: string }>();

    if (!migrated?.value) {
      const now = Date.now();
      try {
        const legacy = await db
          .prepare(
            "SELECT id, title, description, duration, file_size, poster_url, asset_url, download_count, created_at FROM videos ORDER BY created_at DESC",
          )
          .all<{
            id: string;
            title: string;
            description?: string;
            duration?: number;
            file_size?: number;
            poster_url?: string;
            asset_url: string;
            download_count?: number;
            created_at?: string;
          }>();

        const rows = legacy.results || [];
        for (let i = 0; i < rows.length; i++) {
          const v = rows[i];
          if (!v || !v.asset_url) continue;
          const parsedTs = v.created_at ? Date.parse(v.created_at) : Number.NaN;
          const ts = Number.isFinite(parsedTs) ? parsedTs : now - i * 1000;
          const lower = v.asset_url.toLowerCase();
          const mimeType = lower.endsWith(".mov")
            ? "video/quicktime"
            : lower.endsWith(".webm")
              ? "video/webm"
              : "video/mp4";

          await db
            .prepare(`
              INSERT OR IGNORE INTO media_items
                (id, kind, title, album, description, visibility, storage_tier, mime_type, file_size, width, height, duration, asset_url, asset_id, chunks_json, has_thumb, poster_url, downloads, created_at, updated_at)
              VALUES (?, 'video', ?, '视频精选', ?, 'public', 'gh_single', ?, ?, 0, 0, ?, ?, NULL, '[]', 0, ?, ?, ?, ?)
            `)
            .bind(
              v.id,
              v.title || "视频",
              v.description || "",
              mimeType,
              Number(v.file_size) || 0,
              Number(v.duration) || 0,
              v.asset_url,
              v.poster_url || "",
              Number(v.download_count) || 0,
              ts,
              ts,
            )
            .run();
        }
      } catch {
        // legacy videos table may not exist in fresh/test D1
      }
      await db
        .prepare("INSERT OR REPLACE INTO media_meta (key, value) VALUES (?, ?)")
        .bind(GALLERY_MIGRATE_KEY, String(now))
        .run();
    }
  } catch (err) {
    console.error("ensureGalleryTables error:", err);
  }
}

export async function ensureSubLinksTable(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(`
      CREATE TABLE IF NOT EXISTS sub_temp_links (
        token TEXT PRIMARY KEY,
        airport TEXT NOT NULL DEFAULT 'djjc',
        label TEXT NOT NULL DEFAULT '',
        expires_at INTEGER DEFAULT NULL,
        max_uses INTEGER DEFAULT NULL,
        used_count INTEGER NOT NULL DEFAULT 0,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER DEFAULT NULL
      )
    `)
      .run();
    await db
      .prepare(
        "CREATE INDEX IF NOT EXISTS idx_sub_temp_links_created ON sub_temp_links(created_at DESC)",
      )
      .run();
  } catch (err) {
    console.error("ensureSubLinksTable error:", err);
  }
}

const takeoutReadyDbs = new WeakMap<object, Promise<void>>();

export async function ensureTakeoutTable(db: D1Database): Promise<void> {
  const existing = takeoutReadyDbs.get(db);
  if (existing) {
    return existing;
  }
  const initPromise = db
    .prepare(`
      CREATE TABLE IF NOT EXISTS takeout_ledger (
        id TEXT PRIMARY KEY,
        revision INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        payload TEXT NOT NULL
      )
    `)
    .run()
    .then(() => undefined)
    .catch((err) => {
      takeoutReadyDbs.delete(db);
      throw err;
    });
  takeoutReadyDbs.set(db, initPromise);
  return initPromise;
}

export const DEFAULT_VOXEL_WORLD_ID = "public-oasis";
export const DEFAULT_VOXEL_WORLD_NAME = "公共绿洲";
export const DEFAULT_VOXEL_WORLD_SEED = 20260412;

const voxelReadyDbs = new WeakMap<object, Promise<void>>();

export async function ensureVoxelTables(db: D1Database): Promise<void> {
  const existing = voxelReadyDbs.get(db);
  if (existing) {
    return existing;
  }
  const initPromise = initVoxelTablesOnce(db).catch((err) => {
    voxelReadyDbs.delete(db);
    throw err;
  });
  voxelReadyDbs.set(db, initPromise);
  return initPromise;
}

async function initVoxelTablesOnce(db: D1Database): Promise<void> {
  await Promise.all([
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS voxel_worlds (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        seed INTEGER NOT NULL,
        is_locked INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 0,
        epoch INTEGER NOT NULL DEFAULT 1,
        block_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
      .run(),
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS voxel_blocks (
        world_id TEXT NOT NULL,
        x INTEGER NOT NULL,
        y INTEGER NOT NULL,
        z INTEGER NOT NULL,
        block_id INTEGER NOT NULL,
        rev INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (world_id, x, y, z)
      )
    `)
      .run(),
  ]);

  await db
    .prepare("CREATE INDEX IF NOT EXISTS idx_voxel_blocks_world_rev ON voxel_blocks(world_id, rev)")
    .run();

  const now = Date.now();
  await db
    .prepare(`
      INSERT OR IGNORE INTO voxel_worlds
        (id, name, seed, is_locked, revision, epoch, block_count, created_at, updated_at)
      VALUES (?, ?, ?, 0, 0, 1, 0, ?, ?)
    `)
    .bind(DEFAULT_VOXEL_WORLD_ID, DEFAULT_VOXEL_WORLD_NAME, DEFAULT_VOXEL_WORLD_SEED, now, now)
    .run();
}

const gameRecordsReadyDbs = new WeakMap<object, Promise<void>>();

export async function ensureGameRecordsTable(db: D1Database): Promise<void> {
  const existing = gameRecordsReadyDbs.get(db);
  if (existing) {
    return existing;
  }
  const initPromise = db
    .prepare(`
      CREATE TABLE IF NOT EXISTS game_records (
        game_id TEXT PRIMARY KEY,
        best_value INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
    .run()
    .then(() => undefined)
    .catch((err) => {
      gameRecordsReadyDbs.delete(db);
      throw err;
    });
  gameRecordsReadyDbs.set(db, initPromise);
  return initPromise;
}

export const DEFAULT_SIGN_BOARD_ID = "main";

const signReadyDbs = new WeakMap<object, Promise<void>>();

export async function ensureSignTables(db: D1Database): Promise<void> {
  const existing = signReadyDbs.get(db);
  if (existing) {
    return existing;
  }
  const initPromise = initSignTablesOnce(db).catch((err) => {
    signReadyDbs.delete(db);
    throw err;
  });
  signReadyDbs.set(db, initPromise);
  return initPromise;
}

async function initSignTablesOnce(db: D1Database): Promise<void> {
  await Promise.all([
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS sign_board_meta (
        id TEXT PRIMARY KEY,
        is_locked INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 0,
        epoch INTEGER NOT NULL DEFAULT 1,
        active_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )
    `)
      .run(),
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS sign_strokes (
        id TEXT PRIMARY KEY,
        brush TEXT NOT NULL,
        color TEXT NOT NULL,
        size REAL NOT NULL,
        points_json TEXT NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        rev INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
      .run(),
  ]);

  await Promise.all([
    db.prepare("CREATE INDEX IF NOT EXISTS idx_sign_strokes_rev ON sign_strokes(rev)").run(),
    db
      .prepare("CREATE INDEX IF NOT EXISTS idx_sign_strokes_del_rev ON sign_strokes(deleted, rev)")
      .run(),
  ]);

  const now = Date.now();
  await db
    .prepare(`
      INSERT OR IGNORE INTO sign_board_meta
        (id, is_locked, revision, epoch, active_count, updated_at)
      VALUES (?, 0, 0, 1, 0, ?)
    `)
    .bind(DEFAULT_SIGN_BOARD_ID, now)
    .run();
}

const horizonReadyDbs = new WeakMap<object, Promise<void>>();

export async function ensureHorizonTables(db: D1Database): Promise<void> {
  const existing = horizonReadyDbs.get(db);
  if (existing) {
    return existing;
  }
  const initPromise = initHorizonTablesOnce(db).catch((err) => {
    horizonReadyDbs.delete(db);
    throw err;
  });
  horizonReadyDbs.set(db, initPromise);
  return initPromise;
}

async function initHorizonTablesOnce(db: D1Database): Promise<void> {
  await db
    .prepare(`
      CREATE TABLE IF NOT EXISTS horizon_scores (
        id TEXT PRIMARY KEY,
        track_id TEXT NOT NULL DEFAULT 'twilight_lake',
        category TEXT NOT NULL,
        nickname TEXT NOT NULL,
        car_id TEXT NOT NULL,
        model_id TEXT,
        score INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )
    `)
    .run();

  // 向后兼容已有线上表：幂等补齐 track_id（历史记录自动归属 twilight_lake）与可选实车字段 model_id
  try {
    await db
      .prepare(
        "ALTER TABLE horizon_scores ADD COLUMN track_id TEXT NOT NULL DEFAULT 'twilight_lake'",
      )
      .run();
  } catch {
    // column already exists
  }

  try {
    await db.prepare("ALTER TABLE horizon_scores ADD COLUMN model_id TEXT").run();
  } catch {
    // column already exists
  }

  await db
    .prepare(
      "CREATE INDEX IF NOT EXISTS idx_horizon_scores_cat_score ON horizon_scores(category, score)",
    )
    .run();

  await db
    .prepare(
      "CREATE INDEX IF NOT EXISTS idx_horizon_scores_track_cat_score ON horizon_scores(track_id, category, score)",
    )
    .run();
}

const sdReadyDbs = new WeakMap<object, Promise<void>>();

export async function ensureSdTables(db: D1Database): Promise<void> {
  const existing = sdReadyDbs.get(db);
  if (existing) {
    return existing;
  }
  const initPromise = initSdTablesOnce(db).catch((err) => {
    sdReadyDbs.delete(db);
    throw err;
  });
  sdReadyDbs.set(db, initPromise);
  return initPromise;
}

async function initSdTablesOnce(db: D1Database): Promise<void> {
  await Promise.all([
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS sd_config (
        id TEXT PRIMARY KEY,
        engine TEXT NOT NULL DEFAULT 'comfyui',
        model_preset TEXT NOT NULL DEFAULT 'sdxl_turbo',
        model_url TEXT NOT NULL DEFAULT '',
        model_filename TEXT NOT NULL DEFAULT '',
        kaggle_slug TEXT NOT NULL DEFAULT 'web-cenj-sd-worker',
        kaggle_datasets TEXT NOT NULL DEFAULT '',
        use_gdrive INTEGER NOT NULL DEFAULT 1,
        gdrive_root_folder_id TEXT NOT NULL DEFAULT '18oXBRnjmOtS7Tf3LISlf0vsFBIVFHwkk',
        enable_tunnel INTEGER NOT NULL DEFAULT 0,
        idle_timeout_min INTEGER NOT NULL DEFAULT 30,
        auto_wake INTEGER NOT NULL DEFAULT 1,
        default_steps INTEGER NOT NULL DEFAULT 4,
        default_cfg REAL NOT NULL DEFAULT 1.5,
        default_width INTEGER NOT NULL DEFAULT 768,
        default_height INTEGER NOT NULL DEFAULT 768,
        updated_at INTEGER NOT NULL
      )
    `)
      .run(),
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS sd_worker (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'offline',
        active_engine TEXT NOT NULL DEFAULT '',
        gpu_name TEXT NOT NULL DEFAULT '',
        vram_used_mb INTEGER NOT NULL DEFAULT 0,
        vram_total_mb INTEGER NOT NULL DEFAULT 0,
        loaded_model TEXT NOT NULL DEFAULT '',
        tunnel_url TEXT NOT NULL DEFAULT '',
        status_message TEXT NOT NULL DEFAULT '',
        current_job_id TEXT NOT NULL DEFAULT '',
        kaggle_status TEXT NOT NULL DEFAULT '',
        stop_requested INTEGER NOT NULL DEFAULT 0,
        tunnel_requested INTEGER NOT NULL DEFAULT 0,
        session_token_hash TEXT NOT NULL DEFAULT '',
        session_started_at INTEGER NOT NULL DEFAULT 0,
        last_heartbeat_at INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )
    `)
      .run(),
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS sd_jobs (
        id TEXT PRIMARY KEY,
        prompt TEXT NOT NULL,
        negative_prompt TEXT NOT NULL DEFAULT '',
        engine TEXT NOT NULL DEFAULT 'comfyui',
        mode TEXT NOT NULL DEFAULT 'txt2img',
        workflow_json TEXT NOT NULL DEFAULT '',
        width INTEGER NOT NULL DEFAULT 768,
        height INTEGER NOT NULL DEFAULT 768,
        steps INTEGER NOT NULL DEFAULT 4,
        cfg REAL NOT NULL DEFAULT 1.5,
        seed INTEGER NOT NULL DEFAULT -1,
        sampler TEXT NOT NULL DEFAULT 'euler_ancestral',
        nickname TEXT NOT NULL DEFAULT '访客',
        status TEXT NOT NULL DEFAULT 'queued',
        progress INTEGER NOT NULL DEFAULT 0,
        progress_text TEXT NOT NULL DEFAULT '',
        error_message TEXT NOT NULL DEFAULT '',
        image_mime TEXT NOT NULL DEFAULT '',
        image_size INTEGER NOT NULL DEFAULT 0,
        gdrive_file_id TEXT NOT NULL DEFAULT '',
        gdrive_meta_id TEXT NOT NULL DEFAULT '',
        actual_seed INTEGER,
        model_used TEXT NOT NULL DEFAULT '',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER
      )
    `)
      .run(),
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS sd_image_blobs (
        job_id TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (job_id, chunk_index)
      )
    `)
      .run(),
    db
      .prepare(`
      CREATE TABLE IF NOT EXISTS sd_secrets (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
      .run(),
  ]);

  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS sd_sessions (id TEXT PRIMARY KEY,expires INTEGER NOT NULL)",
    )
    .run();
  const migrations = [
    "ALTER TABLE sd_jobs ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'",
    "ALTER TABLE sd_jobs ADD COLUMN owner_hash TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sd_jobs ADD COLUMN slot INTEGER DEFAULT NULL",
    "ALTER TABLE sd_jobs ADD COLUMN lease TEXT DEFAULT ''",
    "ALTER TABLE sd_jobs ADD COLUMN attempts INTEGER DEFAULT 0",
    "ALTER TABLE sd_jobs ADD COLUMN last_progress INTEGER DEFAULT 0",
    "ALTER TABLE sd_jobs ADD COLUMN archived INTEGER DEFAULT 0",
    "ALTER TABLE sd_jobs ADD COLUMN retry_drive INTEGER DEFAULT 0",
    "ALTER TABLE sd_jobs ADD COLUMN lora TEXT DEFAULT ''",
    "ALTER TABLE sd_config ADD COLUMN paused INTEGER DEFAULT 0",
    "ALTER TABLE sd_config ADD COLUMN user_limit INTEGER DEFAULT 5",
    "ALTER TABLE sd_config ADD COLUMN queue_limit INTEGER DEFAULT 20",
    "ALTER TABLE sd_config ADD COLUMN max_gpus INTEGER DEFAULT 1",
    "ALTER TABLE sd_config ADD COLUMN aux_models TEXT DEFAULT ''",
    "ALTER TABLE sd_config ADD COLUMN relay_mode TEXT DEFAULT 'auto'",
    "ALTER TABLE sd_config ADD COLUMN split_engines INTEGER DEFAULT 0",
    "ALTER TABLE sd_worker ADD COLUMN secondary_url TEXT DEFAULT ''",
    "ALTER TABLE sd_worker ADD COLUMN gpu_count INTEGER DEFAULT 1",
    "ALTER TABLE sd_worker ADD COLUMN week INTEGER DEFAULT 0",
    "ALTER TABLE sd_worker ADD COLUMN online_ms INTEGER DEFAULT 0",
    "ALTER TABLE sd_config ADD COLUMN use_gdrive INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE sd_config ADD COLUMN gdrive_root_folder_id TEXT NOT NULL DEFAULT '18oXBRnjmOtS7Tf3LISlf0vsFBIVFHwkk'",
    "ALTER TABLE sd_jobs ADD COLUMN gdrive_file_id TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sd_jobs ADD COLUMN gdrive_meta_id TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sd_jobs ADD COLUMN init_image_data TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sd_jobs ADD COLUMN denoise REAL NOT NULL DEFAULT 0.7",
    "ALTER TABLE sd_jobs ADD COLUMN controlnet_model TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sd_jobs ADD COLUMN controlnet_weight REAL NOT NULL DEFAULT 0.8",
    "ALTER TABLE sd_jobs ADD COLUMN control_image_data TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE sd_config ADD COLUMN provider_mode TEXT DEFAULT 'agent'",
    "ALTER TABLE sd_config ADD COLUMN direct_url TEXT DEFAULT ''",
    "ALTER TABLE sd_config ADD COLUMN hourly_rate REAL DEFAULT 0",
    "ALTER TABLE sd_config ADD COLUMN billing_currency TEXT DEFAULT 'USD'",
    "ALTER TABLE sd_config ADD COLUMN console_url TEXT DEFAULT 'https://console.nexgpu.net/'",
    "ALTER TABLE sd_config ADD COLUMN public_models TEXT DEFAULT ''",
    "ALTER TABLE sd_config ADD COLUMN idle_action TEXT DEFAULT 'keep'",
    "ALTER TABLE sd_worker ADD COLUMN remote_models_json TEXT DEFAULT ''",
    "ALTER TABLE sd_jobs ADD COLUMN checkpoint TEXT DEFAULT ''",
    "ALTER TABLE sd_jobs ADD COLUMN remote_id TEXT DEFAULT ''",
  ];
  const known = new Set<string>();
  for (const table of ["sd_config", "sd_worker", "sd_jobs"]) {
    const rows = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
    for (const row of rows.results) known.add(`${table}.${row.name}`);
  }
  for (const sql of migrations) {
    const parts = sql.split(" ");
    if (known.has(`${parts[2]}.${parts[5]}`)) continue;
    try {
      await db.prepare(sql).run();
    } catch (err) {
      if (!/duplicate column/i.test(String(err))) throw err;
    }
  }

  await Promise.all([
    db
      .prepare(
        "CREATE INDEX IF NOT EXISTS idx_sd_jobs_status_created ON sd_jobs(status, created_at)",
      )
      .run(),
    db
      .prepare(
        "CREATE INDEX IF NOT EXISTS idx_sd_jobs_retry ON sd_jobs(retry_drive) WHERE retry_drive>0",
      )
      .run(),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_sd_jobs_created ON sd_jobs(created_at DESC)").run(),
  ]);

  const now = Date.now();
  await Promise.all([
    db
      .prepare("INSERT OR IGNORE INTO sd_config (id, updated_at) VALUES ('main', ?)")
      .bind(now)
      .run(),
    db
      .prepare("INSERT OR IGNORE INTO sd_worker (id, updated_at) VALUES ('main', ?)")
      .bind(now)
      .run(),
  ]);
}

export type SdSecretMap = Record<string, string>;

export async function readSdSecrets(db: D1Database): Promise<SdSecretMap> {
  try {
    const res = await db.prepare("SELECT key, value FROM sd_secrets").all<{
      key: string;
      value: string;
    }>();
    const map: SdSecretMap = {};
    for (const row of res.results || []) {
      if (row.key && typeof row.value === "string") {
        map[row.key] = row.value.trim();
      }
    }
    return map;
  } catch {
    return {};
  }
}

export async function writeSdSecret(db: D1Database, key: string, value: string): Promise<void> {
  const clean = value.trim();
  if (!clean) {
    await db.prepare("DELETE FROM sd_secrets WHERE key = ?").bind(key).run();
    return;
  }
  await db
    .prepare(
      "INSERT INTO sd_secrets (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key, clean, Date.now())
    .run();
}
