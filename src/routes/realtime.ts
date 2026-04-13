import { FastifyInstance } from 'fastify';
import { createClient, type SupabaseClient, type RealtimeChannel } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || '';
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || '';

/** Tabelas em `supabase_realtime` (public) — override com REALTIME_ALLOWED_TABLES=foo,bar */
const DEFAULT_ALLOWED_TABLES = [
  'sharezin_users',
  'groups',
  'participants',
  'receipts',
  'receipt_participants',
  'receipt_items',
  'pending_participants',
  'deletion_requests',
  'user_receipt_expenses',
  'notifications',
  'plans',
  'user_subscriptions',
] as const;

function loadAllowedTables(): Set<string> {
  const raw = process.env.REALTIME_ALLOWED_TABLES?.trim();
  if (raw) {
    return new Set(raw.split(',').map((t) => t.trim()).filter(Boolean));
  }
  return new Set(DEFAULT_ALLOWED_TABLES);
}

function makeSupabaseClient(accessToken?: string): SupabaseClient {
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global:
      accessToken && accessToken.length > 0
        ? { headers: { Authorization: `Bearer ${accessToken}` } }
        : {},
  });
}

export async function realtimeRoutes(fastify: FastifyInstance) {
  await fastify.register(async function (fastify) {
    const allowedTables = loadAllowedTables();

    fastify.get('/ws', { websocket: true }, (connection, _req) => {
      let supabase: SupabaseClient | null = null;
      /** Chave estável para saber se o cliente precisa ser recriado (anon vs mesmo JWT). */
      let clientAuthKey: string | null = null;
      let connectionToken: string | undefined;
      const channels = new Map<string, RealtimeChannel>();

      const removeAllChannels = () => {
        if (!supabase) return;
        for (const ch of channels.values()) {
          try {
            void supabase.removeChannel(ch);
          } catch {
            // ignore
          }
        }
        channels.clear();
      };

      const ensureClient = (accessToken?: string): SupabaseClient => {
        const key = accessToken && accessToken.length > 0 ? accessToken : '__anon__';
        if (supabase && clientAuthKey === key) {
          return supabase;
        }
        removeAllChannels();
        supabase = makeSupabaseClient(
          accessToken && accessToken.length > 0 ? accessToken : undefined
        );
        clientAuthKey = key;
        return supabase;
      };

      const cleanup = () => {
        removeAllChannels();
        supabase = null;
        clientAuthKey = null;
        connectionToken = undefined;
      };

      connection.on('close', cleanup);

      connection.on('message', (message: Buffer) => {
        void (async () => {
          try {
            const data = JSON.parse(message.toString()) as {
              type?: string;
              table?: string;
              access_token?: string;
            };

            if (data.type === 'ping') {
              connection.send(JSON.stringify({ type: 'pong' }));
              return;
            }

            if (data.type === 'subscribe' && data.table) {
              if (!supabaseUrl || !supabaseAnonKey) {
                connection.send(
                  JSON.stringify({
                    type: 'error',
                    message: 'Server missing Supabase configuration',
                  })
                );
                return;
              }

              if (!allowedTables.has(data.table)) {
                connection.send(
                  JSON.stringify({
                    type: 'error',
                    message: `Table not allowed: ${data.table}`,
                  })
                );
                return;
              }

              if (typeof data.access_token === 'string' && data.access_token.length > 0) {
                connectionToken = data.access_token;
              }
              const tokenForThisConnection = connectionToken;

              const client = ensureClient(tokenForThisConnection);

              const existing = channels.get(data.table);
              if (existing) {
                void client.removeChannel(existing);
                channels.delete(data.table);
              }

              const channel = client
                .channel(`realtime:${data.table}`)
                .on(
                  'postgres_changes',
                  {
                    event: '*',
                    schema: 'public',
                    table: data.table,
                  },
                  (payload) => {
                    connection.send(
                      JSON.stringify({
                        type: 'change',
                        table: data.table,
                        payload,
                      })
                    );
                  }
                )
                .subscribe();

              channels.set(data.table, channel);

              connection.send(
                JSON.stringify({
                  type: 'subscribed',
                  table: data.table,
                })
              );
              return;
            }

            connection.send(
              JSON.stringify({
                type: 'error',
                message: 'Invalid message format',
              })
            );
          } catch (error) {
            console.error('WebSocket error:', error);
            connection.send(
              JSON.stringify({
                type: 'error',
                message: 'Invalid message format',
              })
            );
          }
        })();
      });

      connection.send(
        JSON.stringify({
          type: 'connected',
          message: 'Connected to realtime server',
        })
      );
    });
  });
}
