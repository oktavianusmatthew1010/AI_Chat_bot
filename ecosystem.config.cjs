module.exports = {
  apps: [
    {
      name: 'ai-cs-platform',
      script: 'node_modules/.bin/tsx',
      args: 'src/index.ts',
      instances: 1,
      exec_mode: 'fork',
      env: { NODE_ENV: 'production' },
      max_memory_restart: '512M',
      out_file: './logs/out.log',
      error_file: './logs/err.log',
      time: true,
    },
  ],
};
