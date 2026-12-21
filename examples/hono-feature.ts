// Illustrative linear endpoint (max 1 hop): adapt to installed Hono/Zod/Drizzle versions.
// No Dependencies bag, no service.ts, no Repository wrapper, no Row -> Entity -> DTO mapper.
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from './db'
import { tasks } from './db/schema'

const createTaskSchema = z.object({ title: z.string().trim().min(1).max(120) })

type AppEnv = { Variables: { actor: { id: string; tenantId: string } } }

export const taskRoutes = new Hono<AppEnv>()
  .post('/', zValidator('json', createTaskSchema), async (c) => {
    const actor = c.get('actor')
    const { title } = c.req.valid('json')
    const [task] = await db
      .insert(tasks)
      .values({ title, ownerId: actor.id, tenantId: actor.tenantId })
      .returning({ id: tasks.id, title: tasks.title })
    return c.json(task, 201)
  })
  .get('/:id', async (c) => {
    const actor = c.get('actor')
    const [task] = await db
      .select({ id: tasks.id, title: tasks.title })
      .from(tasks)
      .where(and(eq(tasks.id, c.req.param('id')), eq(tasks.tenantId, actor.tenantId)))
      .limit(1)
    if (!task) return c.json({ error: 'NOT_FOUND' }, 404)
    return c.json(task)
  })
