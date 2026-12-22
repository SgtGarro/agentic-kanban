import "dotenv/config";
import { count } from "drizzle-orm";
import { db, pool } from "./index";
import { projects } from "./schema";

async function init() {
  const [{ value }] = await db.select({ value: count() }).from(projects);

  if (Number(value) === 0) {
    const [created] = await db
      .insert(projects)
      .values({
        name: "Proyecto Principal",
        slug: "proyecto-principal",
        repoPath: "",
        wipLimitPerAgent: 1,
      })
      .returning();

    console.log(
      `[db:init] Proyecto inicial creado automáticamente: '${created.name}' (${created.id}).`
    );
  } else {
    console.log(`[db:init] Base de datos lista (${value} proyecto(s) existente(s)).`);
  }
}

init()
  .catch((err) => {
    console.error("[db:init] Error al inicializar proyecto por defecto:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
