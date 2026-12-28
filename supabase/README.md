## Supabase 部署

### 1. 新建项目

在 Supabase Dashboard → SQL Editor 里依次执行 `supabase/sql/` 下的文件：

| 顺序 | 文件 | 内容 |
|---|---|---|
| 1 | `question_bank.sql` | 题库和考试设置（每次保存新增一个版本） |
| 2 | `exam_reports.sql` | 答卷和成绩 |
| 3 | `ai_provider_settings.sql` | AI 密钥，只有服务端函数能读 |
| 4 | `exam_feedbacks.sql` | 反馈工单和 `exam-feedbacks` 存储桶 |
| 5 | `satisfaction_ratings.sql` | 评分满意度 |
| 6 | `storage_buckets.sql` | `exam-assets`（题目配图）和 `exam-reports`（旧版成绩单文件）存储桶 |
| 7 | `v1_6_upgrade.sql` | 成绩列表用的自动字段、`exam_ip_records` 表（IP 记录） |
| 8 | `v1_6_lockdown.sql` | 收回公开权限 |

然后部署服务端函数（见第 3 节）。

### 2. 从 1.5 升级到 1.6

顺序不能换，否则 1.5 的教师端会看不到成绩：

1. 先备份 `question_bank` 和 `exam_reports` 两张表。
2. 执行 `v1_6_upgrade.sql`。它只新增内容，1.5 的客户端不受影响。
3. 按第 3 节的顺序部署全部函数。之后 1.5 教师端的 AI 密钥框是空的，“检测连通性”会显示不可用；密钥还在，阅卷不受影响。
4. 发布 1.6，老师的电脑先装好。
5. 执行 `v1_6_lockdown.sql`。还没更新的学生机照样能考试、交卷。

第 5 步以后考试出问题，执行 `v1_6_lockdown_rollback.sql` 就能恢复原来的权限。

### 3. 服务端函数

```bash
supabase functions deploy exam-session --no-verify-jwt --use-api
supabase functions deploy admin-exam-data --no-verify-jwt --use-api
supabase functions deploy ai-proxy --no-verify-jwt --use-api
supabase functions deploy admin-upsert-ai-settings --no-verify-jwt --use-api
supabase functions deploy admin-get-ai-settings --no-verify-jwt --use-api
```

从 1.5 升级时，`admin-upsert-ai-settings` 必须先于 `admin-get-ai-settings`：新的“读取”不再返回密钥，而旧的“保存”会把空的密钥框当成清空。退回旧版时顺序相反。

| 函数 | 谁调用 | 作用 |
|---|---|---|
| `exam-session` | 学生端 | 检查考试密钥和重考规则、收答卷、存成绩、记录 IP |
| `admin-exam-data` | 教师端 | 成绩列表、答卷内容、重评、删除、保存题库 |
| `admin-get-ai-settings` | 教师端 | 读 AI 设置，只返回密钥的末四位 |
| `admin-upsert-ai-settings` | 教师端 | 保存 AI 设置，密钥留空表示不改 |
| `ai-proxy` | 两端 | 转发 AI 请求 |

教师端的函数都用请求头 `x-admin-password` 检查管理密码，所以部署时关掉 JWT 检查。
函数用到的 `SUPABASE_URL` 和 `SUPABASE_SERVICE_ROLE_KEY` 由 Supabase 自动提供。

### 4. 权限

执行 `v1_6_lockdown.sql` 以后，用公开密钥只能：

- 读 `question_bank` 里的考试设置（学生机开考要用）；
- 往 `exam_reports` 新增不带 `sessionId` 的答卷（给没更新的 1.5 学生机用，全部更新后可以去掉这条策略）；
- 提交反馈工单和满意度（在 Supabase 后台看）。

读成绩、改题库、看 IP 记录都要经过服务端函数。

管理密码要用 16 位以上的随机密码。

### 5. IP 记录

`exam_ip_records` 在开考、断线重连、交卷时各记一条：公网 IP（由服务器从请求里取，客户端改不了）、局域网 IP、电脑名、切屏次数。它只记录，不做判断。删除答卷时会一起删除。
