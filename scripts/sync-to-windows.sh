#!/usr/bin/env bash
# 把 WSL 里的工作副本同步回 Windows，供微信开发者工具预览 / 上传。
# 用法：
#   ./scripts/sync-to-windows.sh          # 增量同步（不删除 Windows 上的多余文件）
#   ./scripts/sync-to-windows.sh --mirror # 严格镜像（Windows 上多出来的文件会被删除）
set -euo pipefail

SRC="$HOME/work/pipa-miniprogram"
DST="/mnt/d/上海大学__/微信小程序设计"

if [ ! -d "$SRC" ]; then echo "源目录不存在: $SRC" >&2; exit 1; fi
if [ ! -d "$DST" ]; then echo "目标目录不存在: $DST" >&2; exit 1; fi

OPTS=(-a --exclude 'node_modules' --exclude '.git' --exclude '__pycache__')
if [ "${1:-}" = "--mirror" ]; then
  OPTS+=(--delete)
  echo "模式：镜像（会删除目标端多余文件）"
else
  echo "模式：增量（不删除目标端文件）"
fi

rsync "${OPTS[@]}" "$SRC/" "$DST/"
echo "已同步 → $DST"
