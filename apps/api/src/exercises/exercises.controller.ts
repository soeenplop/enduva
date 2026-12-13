import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  type Exercise,
  ExerciseCreate,
  type ExerciseList,
  ExerciseListQuery,
  type ExerciseSummary,
  ExerciseUpdate,
} from '@enduva/contracts';
import type { Transaction } from '@enduva/db';
import { type SQL, sql } from 'drizzle-orm';

import { RequestTx } from '../db/request-transaction.js';
import { ProblemException } from '../problem/problem.js';
import { localeOf, nameContains, selectExercises } from './read.js';

const DEFAULT_LIMIT = 50;

/** A `text[]` bound as one parameter: Drizzle would expand a JS array into a parameter list. */
const textArray = (values: readonly string[]) =>
  sql`array(select jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;

const summary = ({ aliases: _aliases, instructions: _instructions, ...rest }: Exercise): ExerciseSummary => rest;

/** The exercise library (task 2.1): the seeded global library (read-only) and the user's private custom exercises. */
@Controller('exercises')
export class ExercisesController {
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@RequestTx() tx: Transaction, @Query() query: unknown): Promise<ExerciseList> {
    const parsed = ExerciseListQuery.safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { q, locale, muscle, equipment, offset = 0, limit = DEFAULT_LIMIT } = parsed.data;
    const filters: SQL[] = [sql`true`];
    if (q !== undefined) filters.push(nameContains(q));
    if (muscle !== undefined) filters.push(sql`${muscle} = any(e.primary_muscles)`);
    if (equipment !== undefined) filters.push(sql`e.equipment = ${equipment}`);
    const { rows } = await tx.execute<{ row: Exercise }>(
      sql`${selectExercises(localeOf(locale))}
          where ${sql.join(filters, sql` and `)}
          order by lower(t.name), e.id
          offset ${offset} limit ${limit + 1}`,
    );
    const items = rows.slice(0, limit).map((r) => summary(r.row));
    return { items, nextOffset: rows.length > limit ? offset + limit : null };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async get(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: unknown,
  ): Promise<Exercise> {
    const parsed = ExerciseListQuery.pick({ locale: true }).safeParse(query);
    if (!parsed.success) throw new ProblemException('bad_request');
    return this.read(tx, id, parsed.data.locale);
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@RequestTx() tx: Transaction, @Body() body: unknown): Promise<Exercise> {
    const parsed = ExerciseCreate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { locale, name, type, equipment, primaryMuscles, secondaryMuscles, mechanic, force } = parsed.data;
    const { rows } = await tx.execute<{ id: string }>(
      sql`insert into app.exercises (owner_user_id, type, equipment, primary_muscles, secondary_muscles, mechanic, force)
          values (app.current_user_id(), ${type}, ${equipment}, ${textArray(primaryMuscles)}, ${textArray(secondaryMuscles)},
                  ${mechanic}, ${force})
          returning id`,
    );
    const id = rows[0]!.id;
    await tx.execute(
      sql`insert into app.exercise_translations (exercise_id, locale, name) values (${id}, ${locale}, ${name})`,
    );
    return this.read(tx, id, locale);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  async update(
    @RequestTx() tx: Transaction,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
  ): Promise<Exercise> {
    const parsed = ExerciseUpdate.safeParse(body);
    if (!parsed.success) throw new ProblemException('bad_request');
    const { name, type, equipment, primaryMuscles, secondaryMuscles, mechanic, force } = parsed.data;
    const changes: SQL[] = [];
    if (type !== undefined) changes.push(sql`type = ${type}`);
    if (equipment !== undefined) changes.push(sql`equipment = ${equipment}`);
    if (primaryMuscles !== undefined) changes.push(sql`primary_muscles = ${textArray(primaryMuscles)}`);
    if (secondaryMuscles !== undefined) changes.push(sql`secondary_muscles = ${textArray(secondaryMuscles)}`);
    if (mechanic !== undefined) changes.push(sql`mechanic = ${mechanic}`);
    if (force !== undefined) changes.push(sql`force = ${force}`);
    // Only the user's own exercise: the library has no owner, and RLS hides other users' rows.
    const { rowCount } = await tx.execute(
      sql`update app.exercises set ${changes.length > 0 ? sql.join(changes, sql`, `) : sql`type = type`}
          where id = ${id} and owner_user_id = app.current_user_id()`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
    // A custom exercise is named in the one locale it was created with.
    if (name !== undefined)
      await tx.execute(sql`update app.exercise_translations set name = ${name} where exercise_id = ${id}`);
    return this.read(tx, id, undefined);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  async remove(@RequestTx() tx: Transaction, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    const { rowCount } = await tx.execute(
      sql`delete from app.exercises where id = ${id} and owner_user_id = app.current_user_id()`,
    );
    if ((rowCount ?? 0) === 0) throw new ProblemException('not_found');
  }

  private async read(tx: Transaction, id: string, locale: string | undefined): Promise<Exercise> {
    const { rows } = await tx.execute<{ row: Exercise }>(sql`${selectExercises(localeOf(locale))} where e.id = ${id}`);
    const row = rows[0]?.row;
    if (row === undefined) throw new ProblemException('not_found');
    return row;
  }
}
