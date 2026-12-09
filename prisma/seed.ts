import { prisma } from '../src/lib/prisma.js';

async function main(): Promise<void> {
  await prisma.plan.upsert({
    where: { name: 'free' },
    update: {},
    create: {
      name: 'free',
      displayName: 'Gratuito',
      description: 'Plano gratuito para começar a dividir contas',
      priceMonthly: 0,
      maxParticipantsPerReceipt: 5,
      maxReceiptsPerMonth: 3,
      maxHistoryReceipts: 10,
      features: { exportPdf: false, unlimitedReceipts: false },
      isActive: true,
    },
  });

  await prisma.plan.upsert({
    where: { name: 'premium' },
    update: {},
    create: {
      name: 'premium',
      displayName: 'Premium',
      description: 'Recibos, participantes e histórico ilimitados',
      priceMonthly: 19.9,
      maxParticipantsPerReceipt: null,
      maxReceiptsPerMonth: null,
      maxHistoryReceipts: null,
      features: { exportPdf: true, unlimitedReceipts: true },
      isActive: true,
    },
  });

  console.log('Seed concluído: planos free e premium garantidos.');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
