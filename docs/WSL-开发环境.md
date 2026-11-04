# WSL 开发环境说明

> 建立时间：2026-11-04
> 用途：在 WSL (Ubuntu 22.04) 里继续开发本项目；微信开发者工具仍在 Windows 侧运行。

## 一、项目位置

| 位置 | 路径 | 用途 |
| --- | --- | --- |
| WSL（当前工作副本） | `~/work/pipa-miniprogram` | 写代码、跑测试、装依赖 |
| Windows（预览副本） | `D:\上海大学__\微信小程序设计` | 微信开发者工具打开、预览、上传 |

WSL 里对应的 Windows 路径是 `/mnt/d/上海大学__/微信小程序设计`。

## 二、已安装环境

| 组件 | 版本 | 位置 |
| --- | --- | --- |
| Node.js | v20.20.2 | `~/.local/node`（已写入 `~/.bashrc` 的 PATH） |
| npm | 10.8.2 | 同上；registry 已设为 `https://registry.npmmirror.com` |
| git | 2.34.1 | 系统自带 |
| Python | 3.10.12 | 系统自带 |
| Pillow | 12.2.0 | `pip install --user`（`scripts/gen_pipa_assets.py` 需要） |
| wx-server-sdk | ~2.6.3 | `cloudfunctions/{api,auth,cleanup}/node_modules` 已装 |

没有用 root 安装任何东西，卸载只需删掉 `~/.local/node`。

## 三、常用命令

```bash
cd ~/work/pipa-miniprogram

# 跑全部测试（357 项）
node --test tests/

# 只跑某个测试文件
node --test tests/stats-ui.test.js

# 生成素材（需要 Pillow）
python3 scripts/gen_pipa_assets.py

# 云函数装依赖（新增云函数时）
(cd cloudfunctions/api && npm install)
```

新开一个终端会自动带上 Node 的 PATH；如果没生效，执行 `source ~/.bashrc`。

## 四、与 Windows 的同步

微信开发者工具只能读 Windows 路径，所以改完代码需要同步过去：

```bash
cd ~/work/pipa-miniprogram
./scripts/sync-to-windows.sh            # 增量同步，不删 Windows 上多余的文件
./scripts/sync-to-windows.sh --mirror   # 严格镜像，Windows 上多出来的文件会被删掉
```

脚本会排除 `node_modules`、`.git`、`__pycache__`。

同步后在微信开发者工具里点「编译」即可看到效果；改了云函数还要在工具里「上传并部署」。

> 也可以让开发者工具直接打开 `\\wsl.localhost\Ubuntu-22.04\home\mary\work\pipa-miniprogram`，
> 但跨 9P 文件系统的监听较慢，编译和热重载会明显变卡，不推荐日常用。

## 五、这次迁移做的唯一代码改动

`miniprogram/pages/checkin/checkin.js`：日历的「年/月」原来取 `new Date()`（设备真实日期），
改成取 `store.today()`。生产行为不变（两者都来自设备时间），但测试里 `store.today()` 是被 mock 的，
改成从它推导后，日历月份才会跟着 mock 走。

原因：`tests/stats-ui.test.js` 的「打卡日历标记任务截止日」用例把 today 固定在 `2026-10-13`，
而日历月份取真实日期。到了 11 月，日历渲染的是 11 月，`2026-10-13` 这一天不存在，测试就挂了。
这个失败和 WSL 无关——在 Windows 上同一天跑同样会挂（已核实）。

改动后 WSL 与 Windows 两边都是 357/357 通过。

## 六、Git 与 GitHub

| 项 | 值 |
| --- | --- |
| 远程仓库 | https://github.com/aalandbartelt-cyber/pipa-teaching （private） |
| 默认分支 | `main` |
| 工具 | WSL 内 `gh` 2.97.0（`~/.local/bin/gh`），已 `gh auth setup-git` |

日常流程：

```bash
cd ~/work/pipa-miniprogram
git status                 # 看改动
git add -A && git commit -m "feat: ..."
git push                   # 已配置凭据，无需再登录
./scripts/sync-to-windows.sh   # 需要预览时再同步到 Windows
```

`.gitignore` 排除了 `node_modules/`、`project.private.config.json`、`*.mp4`、`琵琶教学小程序开发流程_*.json`、`.workbuddy-ai/` 等。仓库里是 12MB 左右的代码与文档；演示视频和早期对话导出仍留在本地磁盘，需要的话可以后续用 Git LFS 补。
