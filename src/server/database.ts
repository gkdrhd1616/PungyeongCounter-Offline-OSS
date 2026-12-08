// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export type QueryResult<Row> = { rows: Row[]; rowCount?: number; affectedRows?: number };
export interface QueryExecutor {
  query<Row>(sql: string, parameters?: unknown[]): Promise<QueryResult<Row>>;
}
export interface LaundryDatabase extends QueryExecutor {
  transaction<Result>(callback: (transaction: QueryExecutor) => Promise<Result>): Promise<Result>;
}
