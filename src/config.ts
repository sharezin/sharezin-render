function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} não definida`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3001),
  host: process.env.HOST ?? '0.0.0.0',
  // Lista separada por vírgula, ex: "http://localhost:3000,https://sharezin.vercel.app"
  corsOrigins: (process.env.CORS_ORIGIN ?? 'http://localhost:3000').split(',').map((o) => o.trim()),
  jwtSecret: required('JWT_SECRET'),
};
