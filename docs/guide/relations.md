---
title: Relations
description: Define one-to-one, one-to-many and many-to-many relations in BareORM, load them with include, filter by them and manage pivot tables.
---

# Relations

Relations describe how two tables are linked. Declare them once on the repository, and you can load related rows, filter by them, and join through them.

```ts
import { BaseRepository, createDatabase } from 'bareorm';

interface User { id: number; email: string; name: string; age: number }
interface Post {
  id: number;
  user_id: number;
  title: string;
  views: number;
  published: boolean;
}
interface Role { id: number; name: string }

class UserRepository extends BaseRepository<User, { posts: Post[]; roles: Role[] }> {
  protected tableName = 'users';
  protected fillables = ['email', 'name', 'age'];

  protected override relations() {
    return {
      posts: this.hasMany(PostRepository),
      roles: this.belongsToMany(RoleRepository),
    };
  }
}

class PostRepository extends BaseRepository<Post, { user: User | null }> {
  protected tableName = 'posts';
  protected fillables = ['user_id', 'title', 'views', 'published'];

  protected override relations() {
    return { user: this.belongsTo(UserRepository) };
  }
}

class RoleRepository extends BaseRepository<Role> {
  protected tableName = 'roles';
  protected fillables = ['name'];
}

const db = createDatabase(process.env.DATABASE_URL!, {
  user: UserRepository,
  post: PostRepository,
  role: RoleRepository,
});
```

The second type argument lists each relation and the type it loads. TypeScript checks that it agrees with `relations()`.

## Kinds of relation

| Method | Use it when | Columns it expects |
| --- | --- | --- |
| `hasOne` | One row in the other table points here | `profiles.user_id` |
| `hasMany` | Many rows in the other table point here | `posts.user_id` |
| `belongsTo` | This row points at the other table | `posts.user_id` |
| `belongsToMany` | A pivot table links the two | `role_user` with `role_id` and `user_id` |

The default names come from the singular table name and its primary key. A pivot table is named after both tables in alphabetical order. When yours differ, pass them.

```ts
class InvoiceRepository extends BaseRepository<{ id: number; payer: number }, { owner: User | null; tags: Role[] }> {
  protected tableName = 'invoices';
  protected fillables = ['payer'];

  protected override relations() {
    return {
      owner: this.belongsTo(UserRepository, { foreignKey: 'payer' }),
      tags: this.belongsToMany(RoleRepository, {
        table: 'invoice_tags',
        foreignKey: 'invoice_id',
        relatedKey: 'tag_id',
      }),
    };
  }
}
```

## Loading related rows

```ts
const users = await db.user.findMany({
  include: {
    posts: {
      where: { published: true },
      orderBy: { views: 'desc' },
      take: 3,
    },
  },
});

users[0]?.posts[0]?.title;
```

`take` applies to each user separately, so every user gets up to three posts. Each relation costs one extra query, no matter how many users there are.

Relations can be nested, and `_count` returns how many related rows there are without loading them.

```ts
await db.post.findMany({
  include: { user: { include: { roles: true } } },
});

const counted = await db.user.findMany({ include: { _count: { select: { posts: true } } } });
counted[0]?._count.posts;
```

Rows nested two levels deep are loaded correctly but typed as `any`.

## Filtering by a relation

```ts
await db.user.findMany({
  where: { posts: { some: { views: { gt: 1000 } } } },
});

await db.post.findMany({
  where: { user: { is: { name: 'Ada' } } },
});
```

Use `some`, `none` and `every` for lists, and `is` and `isNot` for a single row.

## Changing many-to-many links

```ts
await db.user.connect('roles', 1, [1, 2]);
await db.user.disconnect('roles', 1, [2]);
await db.user.set('roles', 1, [1, 3]);
```

`set` makes the list exact. It adds what is missing and removes the rest in one transaction. To read extra columns from the pivot table, list them in `withPivot`; they arrive as `pivot_` followed by the column name.
