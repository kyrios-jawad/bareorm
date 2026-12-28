import { BaseRepository, type DatabaseConnection } from '../../src/index.js';

export interface User { id: number; name: string; email: string | null; age: number; meta: unknown; manager_id: number | null }
export interface Post { id: number; user_id: number; title: string; views: number }
export interface Comment { id: number; post_id: number; body: string }
export interface Role { id: number; name: string }
export interface Profile { id: number; user_id: number; bio: string }

interface UserRelations { posts: Post[]; profile: Profile | null; roles: Role[]; manager: User | null; reports: User[] }

export class UserRepository extends BaseRepository<User, UserRelations> {
  protected tableName = 'users';
  protected fillables = ['name', 'email', 'age', 'meta', 'manager_id'];

  protected override relations() {
    return {
      posts: this.hasMany(PostRepository),
      profile: this.hasOne(() => ProfileRepository),
      roles: this.belongsToMany(RoleRepository, { withPivot: ['level'] }),
      manager: this.belongsTo(UserRepository, { foreignKey: 'manager_id' }),
      reports: this.hasMany(UserRepository, { foreignKey: 'manager_id' }),
    };
  }

  /** Arguments must stay fully typed inside the class, where most queries are written. */
  adults() {
    return this.findMany({ where: { age: { gte: 18 } }, include: { posts: true }, orderBy: { id: 'asc' } });
  }
}

export class PostRepository extends BaseRepository<Post, { user: User | null; comments: Comment[] }> {
  protected tableName = 'posts';
  protected fillables = ['user_id', 'title', 'views'];

  protected override relations() {
    return { user: this.belongsTo(UserRepository), comments: this.hasMany(CommentRepository) };
  }
}

export class CommentRepository extends BaseRepository<Comment> {
  protected tableName = 'comments';
  protected fillables = ['post_id', 'body'];
}

export class RoleRepository extends BaseRepository<Role> {
  protected tableName = 'roles';
  protected fillables = ['name'];
}

export class ProfileRepository extends BaseRepository<Profile> {
  protected tableName = 'profiles';
  protected fillables = ['user_id', 'bio'];
}

export async function createTables(db: DatabaseConnection): Promise<void> {
  await db.query(`
    CREATE TABLE users (id serial PRIMARY KEY, name text NOT NULL, email text UNIQUE, age int DEFAULT 1, meta jsonb, manager_id int);
    CREATE TABLE posts (id serial PRIMARY KEY, user_id int, title text, views int DEFAULT 0);
    CREATE TABLE comments (id serial PRIMARY KEY, post_id int, body text);
    CREATE TABLE profiles (id serial PRIMARY KEY, user_id int, bio text);
    CREATE TABLE roles (id serial PRIMARY KEY, name text);
    CREATE TABLE role_user (user_id int, role_id int, level int DEFAULT 0);
    CREATE TABLE "order" ("userId" int, "group" text);`);
}

/** Ada (36) manages Bob (17) and Cyd (50, no email). Ada wrote A1 and A2, Bob wrote B1. */
export async function seed(db: DatabaseConnection): Promise<void> {
  await db.query(`
    TRUNCATE users, posts, comments, profiles, roles, role_user, "order" RESTART IDENTITY;
    INSERT INTO users (name, email, age, manager_id) VALUES ('Ada', 'ada@x', 36, NULL), ('Bob', 'bob@x', 17, 1), ('Cyd', NULL, 50, 1);
    INSERT INTO posts (user_id, title, views) VALUES (1, 'A1', 10), (1, 'A2', 5), (2, 'B1', 1);
    INSERT INTO comments (post_id, body) VALUES (1, 'c1'), (1, 'c2'), (3, 'c3');
    INSERT INTO profiles (user_id, bio) VALUES (1, 'math');
    INSERT INTO roles (name) VALUES ('admin'), ('editor'), ('guest');
    INSERT INTO role_user VALUES (1, 1, 9), (1, 2, 3), (2, 2, 1);`);
}
