import "dotenv/config";
import { db, pool } from "./index";
import {
  agents,
  projects,
  taskDependencies,
  taskEvents,
  tasks,
} from "./schema";

async function reset() {
  console.log("Limpiando base de datos Agent Kanban desde cero...");

  await db.delete(taskEvents);
  await db.delete(taskDependencies);
  await db.delete(tasks);
  await db.delete(agents);
  await db.delete(projects);

  const [project] = await db
    .insert(projects)
    .values({
      name: "Proyecto Principal",
      slug: "proyecto-principal",
      repoPath: "",
      wipLimitPerAgent: 1,
    })
    .returning();

  console.log(
    `Tablero limpio desde cero. Proyecto base vacío listo: '${project.name}' (0 tareas, 0 agentes, 0 eventos).`
  );
}

reset()
  .catch((err) => {
    console.error("Error al limpiar la base de datos:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
