export const args = ['app-server', '-c', 'cli_auth_credentials_store="file"',
  '-c', 'check_for_update_on_startup=false', '-c', 'analytics.enabled=false',
  '-c', 'feedback.enabled=false', '-c', 'web_search="disabled"',
  ...['apps', 'plugins', 'hooks', 'multi_agent', 'code_mode', 'shell_tool', 'memories',
    'goals', 'view_image', 'default_mode_request_user_input', 'send_async_message',
    'multi_agent_v2', 'enable_request_compression', 'remote_models']
    .flatMap(name => ['-c', 'features.' + name + '=false'])]
