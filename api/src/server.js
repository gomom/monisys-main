import "dotenv/config";
import bcrypt from "bcryptjs";
import cors from "cors";
import express from "express";
import jwt from "jsonwebtoken";
import pg from "pg";

const app = express();
const port = Number(process.env.PORT || 4000);
const jwtSecret = process.env.JWT_SECRET || "change-this-in-real-usage";
const corsOrigin = process.env.CORS_ORIGIN || "http://localhost:8080";

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(express.json({ limit: "10mb" }));

function signToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
    },
    jwtSecret,
    { expiresIn: "8h" },
  );
}

async function attachUser(req, _res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;

  if (!token) {
    req.user = null;
    return next();
  }

  try {
    const payload = jwt.verify(token, jwtSecret);
    const { rows } = await pool.query(
      `
        SELECT
          u.id,
          u.email,
          u.username,
          p.company_id,
          p.department,
          p.status,
          COALESCE(array_agg(ur.role) FILTER (WHERE ur.role IS NOT NULL), '{}') AS roles
        FROM public.users u
        LEFT JOIN public.profiles p ON p.user_id = u.id
        LEFT JOIN public.user_roles ur ON ur.user_id = u.id
        WHERE u.id = $1
        GROUP BY u.id, p.company_id, p.department, p.status
      `,
      [payload.sub],
    );

    req.user = rows[0] || null;
  } catch {
    req.user = null;
  }

  next();
}

app.use(attachUser);

app.get("/health", async (_req, res) => {
  const { rows } = await pool.query("select now() as now");
  res.json({
    ok: true,
    service: "monisys-api",
    databaseTime: rows[0]?.now ?? null,
  });
});

app.post("/auth/bootstrap", async (req, res) => {
  const { email, password, username } = req.body || {};

  if (!email || !password) {
    return res.status(400).json({ error: "email and password are required" });
  }

  const passwordHash = await bcrypt.hash(password, 10);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const userResult = await client.query(
      `
        INSERT INTO public.users (email, password_hash, username)
        VALUES ($1, $2, $3)
        ON CONFLICT (email) DO NOTHING
        RETURNING id, email, username
      `,
      [email.toLowerCase(), passwordHash, username || email.split("@")[0]],
    );

    const user = userResult.rows[0];
    if (!user) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "user already exists" });
    }

    await client.query(
      `
        INSERT INTO public.profiles (user_id, email, username, company_id, status)
        VALUES ($1, $2, $3, $4, 'approved')
      `,
      [user.id, user.email, user.username, "00000000-0000-0000-0000-000000000001"],
    );

    await client.query(
      `
        INSERT INTO public.user_roles (user_id, role, company_id)
        VALUES ($1, 'admin', $2)
      `,
      [user.id, "00000000-0000-0000-0000-000000000001"],
    );

    await client.query("COMMIT");

    return res.status(201).json({
      ok: true,
      user,
      token: signToken(user),
    });
  } catch (error) {
    await client.query("ROLLBACK");
    return res.status(500).json({ error: error.message });
  } finally {
    client.release();
  }
});

app.post("/auth/login", async (req, res) => {
  const { email, password } = req.body || {};

  if (!email || !password) {
    return res.status(400).json({ error: "email and password are required" });
  }

  const { rows } = await pool.query(
    `
      SELECT
        u.id,
        u.email,
        u.username,
        u.password_hash,
        p.company_id,
        p.department,
        p.status,
        COALESCE(array_agg(ur.role) FILTER (WHERE ur.role IS NOT NULL), '{}') AS roles
      FROM public.users u
      LEFT JOIN public.profiles p ON p.user_id = u.id
      LEFT JOIN public.user_roles ur ON ur.user_id = u.id
      WHERE u.email = $1
      GROUP BY u.id, p.company_id, p.department, p.status
    `,
    [email.toLowerCase()],
  );

  const user = rows[0];
  if (!user) {
    return res.status(401).json({ error: "invalid credentials" });
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    return res.status(401).json({ error: "invalid credentials" });
  }

  if (user.status && user.status !== "approved") {
    return res.status(403).json({ error: `user status is ${user.status}` });
  }

  return res.json({
    ok: true,
    token: signToken(user),
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      company_id: user.company_id,
      department: user.department,
      status: user.status,
      roles: user.roles,
    },
  });
});

app.get("/auth/me", (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: "unauthorized" });
  }

  return res.json({ ok: true, user: req.user });
});

app.listen(port, () => {
  console.log(`monisys-api listening on :${port}`);
});
