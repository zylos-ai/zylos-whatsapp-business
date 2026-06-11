// PM2 requires CommonJS — .cjs extension is intentional.
const home = process.env.HOME;

module.exports = {
  apps: [{
    name: 'zylos-whatsapp-business',
    script: 'src/index.js',
    cwd: `${home}/zylos/.claude/skills/whatsapp-business`,
    env: {
      NODE_ENV: 'production'
    },
    autorestart: true,
    stop_exit_codes: [0],
    max_restarts: 10,
    min_uptime: '10s',
    restart_delay: 5000,
    kill_timeout: 5000,
    error_file: `${home}/zylos/components/whatsapp-business/logs/error.log`,
    out_file: `${home}/zylos/components/whatsapp-business/logs/out.log`,
    log_date_format: 'YYYY-MM-DD HH:mm:ss'
  }]
};
