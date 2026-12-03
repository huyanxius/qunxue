# 隔离加密备份

使用安装好的后端环境执行 `python backend/scripts/security_backup.py backup --key-file <独立32字节密钥文件> --archive <新归档> --database app=<已核对数据库>`，可添加其他库别名。AES-256-GCM认证加密，SQLite Backup API包含已提交WAL，最多31库、512MiB归档；逐库一致，不是跨库原子切点。密钥不与归档同目录保管，Windows须另配ACL。

`restore --destination <全新目录>`只写隔离副本并留下DO_NOT_ACTIVATE标记。恢复前验证文件清单、主分支sealed媒体验证器、删除记录、恢复会话／重置令牌撤销和业务数据；没有完整删除记录不得激活。该工具不会自动重放跨模块删除、不覆盖生产，不替代既有备份／发布器，也没有配置调度、异地保留、密钥托管或生产RPO/RTO。
