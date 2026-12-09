import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../lib/auth.js';
import { listClosedExpensesForUser } from '../services/expenseService.js';

const round2 = (n: number): number => Number(n.toFixed(2));

interface ReceiptAgg {
  receipt_id: string;
  receipt_title: string;
  receipt_date: Date;
  total_spent: number;
  is_closed: boolean;
}

export const dashboardRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: { year?: string } }>(
    '/dashboard-stats',
    { preHandler: authenticate },
    async (request, reply) => {
      const year = /^\d{4}$/.test(request.query.year ?? '')
        ? request.query.year!
        : String(new Date().getFullYear());

      // Uma consulta só: as três agregações são derivadas das mesmas linhas
      const rows = await listClosedExpensesForUser(request.authUser!.id);

      const byMonth = new Map<string, { total: number; receipts: Set<string> }>();
      const byDay = new Map<string, { total: number; receipts: Set<string> }>();
      const byReceipt = new Map<string, ReceiptAgg>();

      const accumulate = (map: typeof byMonth, key: string, amount: number, receiptId: string) => {
        const entry = map.get(key) ?? { total: 0, receipts: new Set<string>() };
        entry.total += amount;
        entry.receipts.add(receiptId);
        map.set(key, entry);
      };

      for (const row of rows) {
        if (row.period_month.trim() !== '') {
          accumulate(byMonth, row.period_month, row.total_spent, row.receipt_id);
        }
        if (row.period_day.trim() !== '' && row.period_day.startsWith(year)) {
          accumulate(byDay, row.period_day, row.total_spent, row.receipt_id);
        }

        const current = byReceipt.get(row.receipt_id);
        if (current) {
          current.total_spent += row.total_spent;
        } else {
          byReceipt.set(row.receipt_id, {
            receipt_id: row.receipt_id,
            receipt_title: row.receipt_title,
            receipt_date: row.receipt_date,
            total_spent: row.total_spent,
            is_closed: row.is_closed,
          });
        }
      }

      reply.header('Cache-Control', 'private, max-age=300');

      return {
        expenses_by_period: [...byMonth.entries()]
          .map(([period, d]) => ({ period, total: round2(d.total), receipt_count: d.receipts.size }))
          .sort((a, b) => a.period.localeCompare(b.period)),
        expenses_by_day: [...byDay.entries()]
          .map(([day, d]) => ({ day, total: round2(d.total), receipt_count: d.receipts.size }))
          .sort((a, b) => a.day.localeCompare(b.day)),
        expense_distribution: [...byReceipt.values()]
          .map((r) => ({ ...r, total_spent: round2(r.total_spent) }))
          .sort((a, b) => b.receipt_date.getTime() - a.receipt_date.getTime()),
      };
    },
  );
};
