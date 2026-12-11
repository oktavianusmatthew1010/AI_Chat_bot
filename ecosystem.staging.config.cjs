// STAGING processes (docs/staging.md) — /opt/aics_staging/ai-cs-platform,
// dash-chat-stg.96ghq.com + cs-chat-stg.96ghq.com. Runs as the `aics` user
// next to production, so every name and port differs from ecosystem.config.cjs:
//   aics-stg-api    bot + widget + admin API   :3100  (prod ai-cs-platform :3000)
//   aics-stg-admin  Next.js dashboard          :3101  (prod aics-admin     :3001)
//   aics-stg-mock-line  stand-in LINE API      :4047  (no prod twin)
// Settings come from the staging .env (PORT, DATABASE_URL=aics_staging,
// BO_MOCK, TICKETING_MOCK …) and admin/.env.production (AICS_API_ORIGIN,
// NEXT_PUBLIC_CHAT_ORIGIN — both read at `next build`).
// Start / reload from a clean login shell (same PM2 snapshot trap as prod):
//   su - aics -c 'cd /opt/aics_staging/ai-cs-platform && pm2 start ecosystem.staging.config.cjs && pm2 save'
module.exports = {
  apps: [
    {
      name: 'aics-stg-api',
      cwd: __dirname,
      script: 'node_modules/.bin/tsx',
      args: 'src/index.ts',
      instances: 1,
      exec_mode: 'fork',
      env: { NODE_ENV: 'production', PORT: '3100' },
      max_memory_restart: '512M',
      out_file: './logs/stg-out.log',
      error_file: './logs/stg-err.log',
      time: true,
    },
    {
      name: 'aics-stg-admin',
      cwd: `${__dirname}/admin`,
      script: 'node_modules/.bin/next',
      args: 'start -p 3101 -H 127.0.0.1',
      instances: 1,
      exec_mode: 'fork',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '512M',
      out_file: '../logs/stg-admin-out.log',
      error_file: '../logs/stg-admin-err.log',
      time: true,
    },
    {
      // Stand-in LINE Messaging API (staging mocks every outside system):
      // LINE_API_BASE / LINE_API_DATA_BASE in the staging .env point here.
      name: 'aics-stg-mock-line',
      cwd: __dirname,
      script: 'scripts/qa/mock-line.mjs',
      instances: 1,
      exec_mode: 'fork',
      env: { MOCK_LINE_PORT: '4047' },
      max_memory_restart: '128M',
      out_file: './logs/stg-mock-line-out.log',
      error_file: './logs/stg-mock-line-err.log',
      time: true,
    },
  ],
};
