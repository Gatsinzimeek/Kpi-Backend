export async function up(knex) {
  await knex.schema.alterTable('children', (t) => {
    t.uuid('user_id').unique().references('id').inTable('users').onDelete('SET NULL');
  });

  await knex.schema.createTable('cases', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('child_id').notNullable().references('id').inTable('children').onDelete('CASCADE');
    t.uuid('sponsor_id').references('id').inTable('users').onDelete('SET NULL');
    t.uuid('created_by').notNullable().references('id').inTable('users');
    t.enu('category', ['fees_paid', 'issue', 'other']).notNullable();
    t.string('subject').notNullable();
    t.enu('status', ['open', 'escalated', 'resolved']).notNullable().defaultTo('open');
    t.timestamps(true, true);
  });

  await knex.schema.createTable('case_messages', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('case_id').notNullable().references('id').inTable('cases').onDelete('CASCADE');
    t.uuid('sender_id').notNullable().references('id').inTable('users');
    t.enu('audience', ['staff', 'child', 'sponsor']).notNullable();
    t.text('body').notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex) {
  await knex.schema.dropTable('case_messages');
  await knex.schema.dropTable('cases');
  await knex.schema.alterTable('children', (t) => t.dropColumn('user_id'));
}