import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

// The route reads the caller from a JWT cookie via getSession(). In a test we
// don't have a browser cookie, so we replace getSession with a stub we control.
vi.mock('@/lib/auth', async (orig) => {
  const actual = await orig<typeof import('@/lib/auth')>();
  return { ...actual, getSession: vi.fn() };
});

import { getSession } from '@/lib/auth';
import { POST } from '@/app/api/enrollments/route';
import {
  resetDb,
  seedUser,
  seedCourse,
  countEnrollments,
} from './helpers/db';

const asUser = (user: { id: number; email: string }) =>
  (getSession as ReturnType<typeof vi.fn>).mockResolvedValue({
    userId: user.id,
    email: user.email,
  });

const enroll = (courseId: number) =>
  POST(
    new NextRequest('http://localhost/api/enrollments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ courseId }),
    })
  );

describe('POST /api/enrollments', () => {
  beforeEach(resetDb);

  it('enrolls a logged-in user in a free course', async () => {
    const user = await seedUser();
    const course = await seedCourse({ price_cents: 0 });
    asUser(user);

    const res = await enroll(course.id);

    expect(res.status).toBe(201);
    expect(await countEnrollments(user.id)).toBe(1);
  });

  it('is idempotent when the same user enrolls twice in sequence', async () => {
    const user = await seedUser();
    const course = await seedCourse({ price_cents: 0 });
    asUser(user);

    await enroll(course.id);
    const second = await enroll(course.id);

    expect(second.status).toBe(200); // "Already enrolled"
    expect(await countEnrollments(user.id)).toBe(1);
  });

  it('rejects an unauthenticated request', async () => {
    const course = await seedCourse({ price_cents: 0 });
    (getSession as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    const res = await enroll(course.id);

    expect(res.status).toBe(401);
  });

  it('rejects enrolling in a paid course through the free path', async () => {
    const user = await seedUser();
    const course = await seedCourse({ price_cents: 2900 });
    asUser(user);

    const res = await enroll(course.id);

    expect(res.status).toBe(400);
    expect(await countEnrollments(user.id)).toBe(0);
  });

  // --- F9: the enrollment race -------------------------------------------
  // The v0.1 handler checked for an enrollment before inserting it. Concurrent
  // requests could pass that check together and then race the UNIQUE constraint.
  // This real-database stress test increases the chance of that interleaving; it
  // does not force a deterministic schedule. The fixed handler must return one
  // created response and an idempotent success response for every other request.
  it('returns one 201 and 200 for the remaining concurrent enrollments', async () => {
    const user = await seedUser();
    const course = await seedCourse({ price_cents: 0 });
    asUser(user);

    const requestCount = 30;
    const responses = await Promise.all(
      Array.from({ length: requestCount }, () => enroll(course.id))
    );
    const statuses = responses.map((r) => r.status);

    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 200)).toHaveLength(
      requestCount - 1
    );
    expect(await countEnrollments(user.id)).toBe(1);
  });
});
