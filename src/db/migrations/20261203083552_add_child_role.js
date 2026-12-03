export const config = { transaction: false };

export async function up(knex) {
  await knex.raw(`ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'child'`);
}
export async function down() {} // Postgres cannot remove an enum value