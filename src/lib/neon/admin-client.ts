import { neon } from "@neondatabase/serverless";
import type { SupabaseClient } from "@supabase/supabase-js";

type DbError = {
  message: string;
  code?: string;
  details?: string;
  hint?: string;
};

type QueryResult<T = unknown> = {
  data: T | null;
  error: DbError | null;
  count?: number | null;
};

type Filter = {
  column: string;
  operator: string;
  value: unknown;
  negate?: boolean;
};

let sqlClient: ReturnType<typeof neon> | null = null;

function getSql(): ReturnType<typeof neon> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required for Neon server-side database access.");
  }
  if (!sqlClient) sqlClient = neon(connectionString, { fullResults: true });
  return sqlClient;
}

function quoteIdentifier(value: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
    throw new Error(`Invalid SQL identifier: ${value}`);
  }
  return `"${value}"`;
}

function quoteTable(value: string): string {
  return value.split(".").map(quoteIdentifier).join(".");
}

function splitCsv(value: string): string[] {
  const result: string[] = [];
  let current = "";
  let depth = 0;
  let quoted = false;
  for (const char of value) {
    if (char === '"' || char === "'") quoted = !quoted;
    if (!quoted && char === "(") depth += 1;
    if (!quoted && char === ")") depth -= 1;
    if (!quoted && depth === 0 && char === ",") {
      if (current.trim()) result.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) result.push(current.trim());
  return result;
}

function selectExpression(value: string): string {
  const field = value.trim();
  if (field === "*") return "*";

  const alias = field.match(/^([a-zA-Z_][a-zA-Z0-9_]*):([a-zA-Z_][a-zA-Z0-9_]*)$/);
  if (alias) return `${quoteIdentifier(alias[2])} AS ${quoteIdentifier(alias[1])}`;

  const asAlias = field.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s+as\s+([a-zA-Z_][a-zA-Z0-9_]*)$/i);
  if (asAlias) return `${quoteIdentifier(asAlias[1])} AS ${quoteIdentifier(asAlias[2])}`;

  const json = field.match(/^([a-zA-Z_][a-zA-Z0-9_]*)(->>|->)([a-zA-Z_][a-zA-Z0-9_]*|'[^']+')$/);
  if (json) {
    const key = json[3].startsWith("'") ? json[3] : `'${json[3]}'`;
    return `${quoteIdentifier(json[1])}${json[2]}${key}`;
  }

  return field.split(".").map(quoteIdentifier).join(".");
}

function selectList(value: string): string {
  if (!value || value.trim() === "*") return "*";
  return splitCsv(value).map(selectExpression).join(", ");
}

function errorResult(error: unknown): DbError {
  const e = error as { message?: string; code?: string; detail?: string; hint?: string };
  return {
    message: e?.message ?? "Database request failed",
    ...(e?.code ? { code: e.code } : {}),
    ...(e?.detail ? { details: e.detail } : {}),
    ...(e?.hint ? { hint: e.hint } : {}),
  };
}

class NeonQueryBuilder implements PromiseLike<QueryResult> {
  private action: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private selected = "*";
  private returning = false;
  private rowsToWrite: Record<string, unknown>[] = [];
  private updateValues: Record<string, unknown> = {};
  private filters: Filter[] = [];
  private rawOr: string[] = [];
  private orders: Array<{ column: string; ascending: boolean; nullsFirst?: boolean }> = [];
  private maxRows: number | null = null;
  private offsetRows = 0;
  private singleMode: "single" | "maybeSingle" | null = null;
  private countMode: "exact" | "planned" | "estimated" | null = null;
  private headOnly = false;
  private conflictColumns: string[] = [];
  private ignoreDuplicates = false;
  private shouldThrow = false;

  constructor(private readonly table: string) {
    quoteTable(table);
  }

  select(columns = "*", options?: { count?: "exact" | "planned" | "estimated"; head?: boolean }): this {
    this.selected = columns;
    this.returning = this.action !== "select";
    if (options?.count) this.countMode = options.count;
    if (options?.head) this.headOnly = true;
    return this;
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[], options?: { count?: "exact" }): this {
    this.action = "insert";
    this.rowsToWrite = Array.isArray(values) ? values : [values];
    if (options?.count) this.countMode = options.count;
    return this;
  }

  upsert(
    values: Record<string, unknown> | Record<string, unknown>[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean; count?: "exact" },
  ): this {
    this.action = "upsert";
    this.rowsToWrite = Array.isArray(values) ? values : [values];
    this.conflictColumns = options?.onConflict?.split(",").map((v) => v.trim()).filter(Boolean) ?? [];
    this.ignoreDuplicates = options?.ignoreDuplicates ?? false;
    if (options?.count) this.countMode = options.count;
    return this;
  }

  update(values: Record<string, unknown>, options?: { count?: "exact" }): this {
    this.action = "update";
    this.updateValues = values;
    if (options?.count) this.countMode = options.count;
    return this;
  }

  delete(options?: { count?: "exact" }): this {
    this.action = "delete";
    if (options?.count) this.countMode = options.count;
    return this;
  }

  eq(column: string, value: unknown): this { return this.addFilter(column, "=", value); }
  neq(column: string, value: unknown): this { return this.addFilter(column, "<>", value); }
  gt(column: string, value: unknown): this { return this.addFilter(column, ">", value); }
  gte(column: string, value: unknown): this { return this.addFilter(column, ">=", value); }
  lt(column: string, value: unknown): this { return this.addFilter(column, "<", value); }
  lte(column: string, value: unknown): this { return this.addFilter(column, "<=", value); }
  like(column: string, value: unknown): this { return this.addFilter(column, "LIKE", value); }
  ilike(column: string, value: unknown): this { return this.addFilter(column, "ILIKE", value); }
  is(column: string, value: unknown): this {
    if (value === null || value === "null") return this.addFilter(column, "IS NULL", null);
    if (value === true || value === "true") return this.addFilter(column, "IS TRUE", null);
    if (value === false || value === "false") return this.addFilter(column, "IS FALSE", null);
    return this.addFilter(column, "IS", value);
  }

  in(column: string, values: unknown[]): this {
    this.filters.push({ column, operator: "IN", value: values });
    return this;
  }

  not(column: string, operator: string, value: unknown): this {
    const op = operator.toLowerCase();
    if (op === "is" && (value === null || value === "null")) {
      return this.addFilter(column, "IS NOT NULL", null);
    }
    if (op === "is" && value === "not.null") {
      return this.addFilter(column, "IS NULL", null);
    }
    if (op === "in") {
      this.filters.push({ column, operator: "IN", value, negate: true });
      return this;
    }
    const mapped: Record<string, string> = {
      eq: "<>", neq: "=", gt: "<=", gte: "<", lt: ">=", lte: ">",
      like: "NOT LIKE", ilike: "NOT ILIKE",
    };
    if (!mapped[op]) throw new Error(`Unsupported NOT filter operator: ${operator}`);
    return this.addFilter(column, mapped[op], value);
  }

  contains(column: string, value: unknown): this {
    this.filters.push({ column, operator: "@>", value });
    return this;
  }

  overlaps(column: string, value: unknown): this {
    this.filters.push({ column, operator: "&&", value });
    return this;
  }

  match(values: Record<string, unknown>): this {
    for (const [column, value] of Object.entries(values)) this.eq(column, value);
    return this;
  }

  filter(column: string, operator: string, value: unknown): this {
    const map: Record<string, string> = {
      eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=",
      like: "LIKE", ilike: "ILIKE", is: "IS",
    };
    if (operator.toLowerCase() === "in") {
      const values = Array.isArray(value)
        ? value
        : typeof value === "string"
          ? value.replace(/^\\(|\\)$/g, "").split(",").map((v) => v.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1")).filter(Boolean)
          : [];
      return this.in(column, values);
    }
    if (!map[operator.toLowerCase()]) throw new Error(`Unsupported filter operator: ${operator}`);
    return this.addFilter(column, map[operator.toLowerCase()], value);
  }

  or(expression: string): this {
    this.rawOr.push(expression);
    return this;
  }

  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): this {
    this.orders.push({
      column,
      ascending: options?.ascending ?? true,
      nullsFirst: options?.nullsFirst,
    });
    return this;
  }

  limit(value: number): this { this.maxRows = Math.max(0, Math.trunc(value)); return this; }
  range(from: number, to: number): this {
    this.offsetRows = Math.max(0, Math.trunc(from));
    this.maxRows = Math.max(0, Math.trunc(to - from + 1));
    return this;
  }
  single(): this { this.singleMode = "single"; return this; }
  maybeSingle(): this { this.singleMode = "maybeSingle"; return this; }
  throwOnError(): this { this.shouldThrow = true; return this; }

  private addFilter(column: string, operator: string, value: unknown): this {
    this.filters.push({ column, operator, value });
    return this;
  }

  private buildWhere(values: unknown[]): string {
    const conditions: string[] = [];
    const bind = (value: unknown) => {
      values.push(value);
      return `$${values.length}`;
    };

    for (const filter of this.filters) {
      const column = quoteIdentifier(filter.column);
      const op = filter.operator;
      if (op === "IN") {
        const list = Array.isArray(filter.value)
          ? filter.value
          : typeof filter.value === "string"
            ? filter.value.replace(/^\(|\)$/g, "").split(",").map((v) => v.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1")).filter(Boolean)
            : [];
        if (list.length === 0) {
          conditions.push(filter.negate ? "TRUE" : "FALSE");
        } else {
          const placeholders = list.map(bind);
          conditions.push(`${filter.negate ? "NOT " : ""}${column} IN (${placeholders.join(", ")})`);
        }
      } else if (op === "IS NULL" || op === "IS NOT NULL" || op === "IS TRUE" || op === "IS FALSE") {
        conditions.push(`${column} ${op}`);
      } else if (op === "IS") {
        conditions.push(`${column} IS NOT DISTINCT FROM ${bind(filter.value)}`);
      } else if (op === "@>") {
        conditions.push(`${column} @> ${bind(filter.value)}`);
      } else if (op === "&&") {
        conditions.push(`${column} && ${bind(filter.value)}`);
      } else if (op === "NOT LIKE" || op === "NOT ILIKE" || op === "LIKE" || op === "ILIKE") {
        conditions.push(`${column} ${op} ${bind(filter.value)}`);
      } else {
        if (filter.value === null && op === "=") conditions.push(`${column} IS NULL`);
        else if (filter.value === null && op === "<>") conditions.push(`${column} IS NOT NULL`);
        else conditions.push(`${column} ${op} ${bind(filter.value)}`);
      }
    }

    for (const expression of this.rawOr) {
      const normalized = expression.trim().replace(/^\(([\s\S]*)\)$/, "$1");
      const clauses = splitCsv(normalized).map((part) => {
        const match = part.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\.(eq|neq|gt|gte|lt|lte|is|like|ilike)\.(.*)$/i);
        if (!match) throw new Error(`Unsupported PostgREST OR filter: ${part}`);
        const col = quoteIdentifier(match[1]);
        const opMap: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", is: "IS", like: "LIKE", ilike: "ILIKE" };
        const op = opMap[match[2].toLowerCase()];
        const raw = match[3];
        if (op === "IS" && raw === "null") return `${col} IS NULL`;
        if (op === "IS" && raw === "not.null") return `${col} IS NOT NULL`;
        const value = raw.replace(/^"(.*)"$/, "$1");
        return `${col} ${op} ${bind(value)}`;
      });
      conditions.push(`(${clauses.join(" OR ")})`);
    }

    return conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
  }

  private async execute(): Promise<QueryResult> {
    try {
      const values: unknown[] = [];
      const table = quoteTable(this.table);
      const where = this.buildWhere(values);
      let query = "";
      let count: number | null = null;

      const bind = (value: unknown) => {
        values.push(value);
        return `$${values.length}`;
      };

      if (this.action === "select") {
        if (this.countMode && this.headOnly) {
          const countResult = await getSql().query(
            `SELECT COUNT(*)::int AS count FROM ${table}${where}`,
            values,
          ) as unknown as { rows: Array<{ count: number }> };
          count = Number(countResult.rows?.[0]?.count ?? 0);
          return { data: null, error: null, count };
        }

        const columns = selectList(this.selected);
        const projection = this.countMode ? `${columns}, COUNT(*) OVER()::int AS "__total_count"` : columns;
        query = `SELECT ${projection} FROM ${table}${where}`;
        if (this.orders.length) {
          query += " ORDER BY " + this.orders.map((item) =>
            `${quoteIdentifier(item.column)} ${item.ascending ? "ASC" : "DESC"}${item.nullsFirst === undefined ? "" : item.nullsFirst ? " NULLS FIRST" : " NULLS LAST"}`
          ).join(", ");
        }
        if (this.maxRows !== null) query += ` LIMIT ${bind(this.maxRows)}`;
        if (this.offsetRows) query += ` OFFSET ${bind(this.offsetRows)}`;
      } else if (this.action === "insert" || this.action === "upsert") {
        if (!this.rowsToWrite.length) return { data: [], error: null, count: 0 };
        const columns = [...new Set(this.rowsToWrite.flatMap((row) => Object.keys(row)))];
        if (!columns.length) throw new Error("Insert requires at least one column.");
        const columnSql = columns.map(quoteIdentifier).join(", ");
        const valueSql = this.rowsToWrite.map((row) =>
          `(${columns.map((column) => bind(row[column] ?? null)).join(", ")})`
        ).join(", ");
        query = `INSERT INTO ${table} (${columnSql}) VALUES ${valueSql}`;
        if (this.action === "upsert") {
          if (!this.conflictColumns.length) throw new Error("Neon upsert requires options.onConflict.");
          const conflict = this.conflictColumns.map(quoteIdentifier).join(", ");
          const updates = columns.filter((column) => !this.conflictColumns.includes(column));
          query += this.ignoreDuplicates || !updates.length
            ? ` ON CONFLICT (${conflict}) DO NOTHING`
            : ` ON CONFLICT (${conflict}) DO UPDATE SET ${updates.map((column) => `${quoteIdentifier(column)} = EXCLUDED.${quoteIdentifier(column)}`).join(", ")}`;
        }
        if (this.returning) query += ` RETURNING ${selectList(this.selected)}`;
      } else if (this.action === "update") {
        const entries = Object.entries(this.updateValues);
        if (!entries.length) throw new Error("Update requires at least one column.");
        const assignments = entries.map(([column, value]) => `${quoteIdentifier(column)} = ${bind(value)}`);
        query = `UPDATE ${table} SET ${assignments.join(", ")}${where}`;
        if (this.returning) query += ` RETURNING ${selectList(this.selected)}`;
      } else {
        query = `DELETE FROM ${table}${where}`;
        if (this.returning) query += ` RETURNING ${selectList(this.selected)}`;
      }

      const raw = await getSql().query(query, values) as unknown as { rows: Record<string, unknown>[]; rowCount?: number };
      let data: unknown = this.returning || this.action === "select" ? (raw.rows ?? []) : null;

      if (this.countMode) {
        const rows = (raw.rows ?? []) as Record<string, unknown>[];
        count = rows.length ? Number(rows[0].__total_count ?? rows.length) : Number(raw.rowCount ?? 0);
        if (rows.length) {
          for (const row of rows) delete row.__total_count;
        }
      }

      if (this.singleMode && Array.isArray(data)) {
        const rows = data as unknown[];
        if (rows.length === 0 && this.singleMode === "maybeSingle") data = null;
        else if (rows.length === 1) data = rows[0];
        else {
          const error = {
            message: rows.length === 0 ? "No rows found" : "Multiple rows returned",
            code: "PGRST116",
            details: `Expected ${this.singleMode === "single" ? "exactly one" : "zero or one"} row, received ${rows.length}.`,
          };
          if (this.shouldThrow) throw Object.assign(new Error(error.message), error);
          return { data: null, error, ...(count !== null ? { count } : {}) };
        }
      }

      return { data: data as unknown, error: null, ...(count !== null ? { count } : {}) };
    } catch (error) {
      const formatted = errorResult(error);
      if (this.shouldThrow) throw Object.assign(new Error(formatted.message), formatted);
      return { data: null, error: formatted };
    }
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

class NeonAdminClient {
  from(table: string): NeonQueryBuilder {
    return new NeonQueryBuilder(table);
  }

  async rpc(functionName: string, args: Record<string, unknown> = {}): Promise<QueryResult> {
    try {
      const fn = quoteIdentifier(functionName);
      const entries = Object.entries(args);
      const values = entries.map(([, value]) => value);
      const namedArgs = entries.map(([key], index) => `${quoteIdentifier(key)} => $${index + 1}`).join(", ");
      const invocation = `public.${fn}(${namedArgs})`;
      const query = `SELECT * FROM ${invocation}`;
      const raw = await getSql().query(query, values) as unknown as { rows: Record<string, unknown>[] };
      const rows = raw.rows ?? [];
      if (rows.length === 0) return { data: null, error: null };
      const keys = Object.keys(rows[0]);
      if (keys.length === 1 && keys[0] === functionName) {
        const scalars = rows.map((row) => row[functionName]);
        return { data: (scalars.length === 1 ? scalars[0] : scalars) as unknown, error: null };
      }
      return { data: rows, error: null };
    } catch (error) {
      return { data: null, error: errorResult(error) };
    }
  }
}

let adminClient: SupabaseClient | null = null;

export function supabaseAdmin(): SupabaseClient {
  if (!adminClient) adminClient = new NeonAdminClient() as unknown as SupabaseClient;
  return adminClient;
}
