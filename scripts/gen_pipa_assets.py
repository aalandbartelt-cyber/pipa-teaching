# 生成琵琶主题素材：Logo 图标 + 首页横幅（扁平国风，主题色一致）
from PIL import Image, ImageDraw
import os

RED = (140, 59, 46, 255)        # #8C3B2E 绛红
RED_DARK = (110, 44, 33, 255)   # 深色细节
GOLD = (201, 160, 99, 255)      # #C9A063 暖金
CREAM = (247, 243, 236, 255)    # #F7F3EC 米白

OUT = os.path.join(os.path.dirname(__file__), '..', 'miniprogram', 'assets')
os.makedirs(OUT, exist_ok=True)


def draw_pipa_legacy(d, cx, cy, scale, body_color, detail_color):
    """绘制高精度琵琶：平滑梨形曲线 + 完整结构"""
    s = scale
    
    # 1. 琴头（弦轴箱）：精细的六边形
    d.polygon([
        (cx - 28 * s, cy - 230 * s),
        (cx + 28 * s, cy - 230 * s),
        (cx + 32 * s, cy - 210 * s),
        (cx + 28 * s, cy - 185 * s),
        (cx - 28 * s, cy - 185 * s),
        (cx - 32 * s, cy - 210 * s)
    ], fill=body_color)
    
    # 2. 弦轴（4个）：精致的圆柱形
    peg_positions = [-222, -212, -198, -188]
    peg_widths = [40, 40, 36, 36]
    for y, half in zip(peg_positions, peg_widths):
        # 轴身
        d.rounded_rectangle(
            [cx - half * s, cy + y * s, cx + half * s, cy + (y + 7) * s],
            radius=3 * s, fill=detail_color
        )
        # 轴端装饰
        d.ellipse(
            [cx - (half + 6) * s, cy + (y - 2) * s, 
             cx + (half + 6) * s, cy + (y + 9) * s],
            fill=detail_color
        )
    
    # 3. 山口：弦轴与琴颈的连接
    d.rounded_rectangle(
        [cx - 22 * s, cy - 182 * s, cx + 22 * s, cy - 172 * s],
        radius=3 * s, fill=detail_color
    )
    
    # 4. 琴颈：细长的长方形（增加宽度到40，更接近真实琵琶）
    d.rounded_rectangle(
        [cx - 40 * s, cy - 172 * s, cx + 40 * s, cy - 45 * s],
        radius=8 * s, fill=body_color
    )
    
    # 5. 琴身：使用简单的贝塞尔曲线生成平滑轮廓
    import math
    
    # 琵琶琴身的真实轮廓控制点（左半边，从上到下）
    # 参考真实琵琶：极度细长，高宽比约3:1
    # 最宽处约130单位（总高度764，宽度260，比例2.94:1）
    ctrl = [
        (0, -50),      # 顶部（连接琴颈，最窄）
        (-5, -45),     # 肩部1
        (-12, -38),    # 肩部2
        (-20, -28),    # 上部1
        (-30, -15),    # 上部2
        (-42, 0),      # 上部3
        (-55, 18),     # 中上部1
        (-70, 40),     # 中上部2
        (-85, 65),     # 中部1
        (-99, 94),     # 中部2
        (-111, 126),   # 中部3
        (-121, 162),   # 中部4
        (-127, 201),   # 接近最宽
        (-130, 243),   # 接近最宽2
        (-130, 287),   # 最宽处（琴身下部，70%位置）
        (-128, 331),   # 开始收窄
        (-123, 373),   # 下部1
        (-114, 413),   # 下部2
        (-101, 449),   # 底部弧线1
        (-85, 480),    # 底部弧线2
        (-66, 504),    # 底部1
        (-45, 521),    # 底部2
        (-23, 531),    # 底部3
        (0, 534)       # 底部中心（收窄）
    ]
    
    def bezier_interpolate(p0, p1, p2, p3, t):
        """三次贝塞尔插值"""
        u = 1 - t
        return (
            u*u*u*p0[0] + 3*u*u*t*p1[0] + 3*u*t*t*p2[0] + t*t*t*p3[0],
            u*u*u*p0[1] + 3*u*u*t*p1[1] + 3*u*t*t*p2[1] + t*t*t*p3[1]
        )
    
    def generate_smooth_curve(points, samples_per_seg=40):
        """从控制点生成平滑的贝塞尔曲线，提高采样密度"""
        if len(points) < 4:
            return points
        
        result = []
        # 使用滑动窗口：每4个点生成一段贝塞尔
        for i in range(len(points) - 3):
            p0, p1, p2, p3 = points[i], points[i+1], points[i+2], points[i+3]
            
            # 跳过第一段的起点避免重复
            start = 1 if i > 0 else 0
            
            for j in range(start, samples_per_seg + 1):
                t = j / samples_per_seg
                pt = bezier_interpolate(p0, p1, p2, p3, t)
                result.append(pt)
        
        return result
    
    # 生成左侧平滑曲线（增加采样密度到40）
    left_curve = generate_smooth_curve(ctrl, 40)
    
    # 生成右侧镜像（从底部到顶部）
    right_curve = [(-x, y) for x, y in reversed(left_curve)]
    
    # 完整轮廓
    full_contour = left_curve + right_curve
    
    # 转换为画布坐标
    body_polygon = [(cx + px * s, cy + py * s) for px, py in full_contour]
    
    # 绘制平滑的琴身（设置outline为None避免毛刺）
    d.polygon(body_polygon, fill=body_color, outline=None)
    
    # 6. 相（琴颈上的6个横条）：均匀分布，宽度略小于琴颈
    for i in range(6):
        y = -165 + i * 18
        half = 15 + i * 0.5  # 琴颈宽度约17，相略窄
        d.rounded_rectangle(
            [cx - half * s, cy + y * s, cx + half * s, cy + (y + 6) * s],
            radius=3 * s, fill=detail_color
        )
    
    # 7. 品（琴身上的多个横条）：宽度必须与琴身轮廓匹配
    # 根据新的琴身控制点计算每个Y位置对应的实际半宽
    def get_body_width_at_y(y_target):
        """在给定Y位置查询琴身的半宽"""
        # 基于当前ctrl控制点的宽度查询
        # ctrl: y值从-50到534，对应x绝对值（半宽）
        segments = [
            (-50, 0), (-45, 5), (-38, 12), (-28, 20), (-15, 30),
            (0, 42), (18, 55), (40, 70), (65, 85), (94, 99),
            (126, 111), (162, 121), (201, 127), (243, 130),
            (287, 130), (331, 128), (373, 123), (413, 114),
            (449, 101), (480, 85), (504, 66), (521, 45),
            (531, 23), (534, 0)
        ]
        # 找到y所在的区间
        for i in range(len(segments) - 1):
            y1, x1 = segments[i]
            y2, x2 = segments[i + 1]
            if y1 <= y_target <= y2:
                # 线性插值
                t = (y_target - y1) / (y2 - y1) if y2 != y1 else 0
                return abs(x1 + t * (x2 - x1))
        return 0
    
    # 品的Y位置（均匀分布在琴身上）
    # 琴身从y=-50到534，品从y=40到470，均匀分布
    pin_y_positions = [40, 105, 175, 250, 330, 405, 470]
    
    for y in pin_y_positions:
        # 计算该位置的琴身半宽，然后留出边距
        body_half = get_body_width_at_y(y)
        # 品条宽度应该是琴身宽度的50%，在琴身内部且不过于狭窄
        half = max(12, body_half * 0.5)
        d.rounded_rectangle(
            [cx - half * s, cy + y * s, cx + half * s, cy + (y + 6) * s],
            radius=2 * s, fill=detail_color
        )
    
    # 8. 琴弦（4根）：从弦轴到覆手
    string_width = max(2, int(2.8 * s))
    string_offsets = [-13, -4.5, 4.5, 13]
    for dx in string_offsets:
        d.line(
            [cx + dx * s, cy - 172 * s, cx + dx * s, cy + 500 * s],
            fill=detail_color, width=string_width
        )
    
    # 9. 覆手（缚手/琴码）：位于琴身底部
    # 主体
    d.rounded_rectangle(
        [cx - 70 * s, cy + 490 * s, cx + 70 * s, cy + 515 * s],
        radius=6 * s, fill=detail_color
    )
    # 装饰线条
    d.line(
        [cx - 60 * s, cy + 498 * s, cx + 60 * s, cy + 498 * s],
        fill=body_color, width=max(1, int(1.5 * s))
    )
    d.line(
        [cx - 60 * s, cy + 507 * s, cx + 60 * s, cy + 507 * s],
        fill=body_color, width=max(1, int(1.5 * s))
    )
    
    # 10. 月牙形复手装饰：缚手上方
    d.ellipse(
        [cx - 18 * s, cy + 135 * s, cx + 18 * s, cy + 158 * s],
        fill=detail_color
    )
    # 挖空中心（形成月牙）
    d.ellipse(
        [cx - 11 * s, cy + 140 * s, cx + 11 * s, cy + 153 * s],
        fill=body_color
    )


def draw_pipa(d, cx, cy, scale, body_color, detail_color):
    """绘制结构清晰、比例接近真实琵琶的扁平轮廓。"""
    import math

    s = scale

    # 左侧琴身轮廓控制点：顶部窄、肩部缓扩、中下段圆鼓、底部收弧。
    body_ctrl = [
        (0, -48), (-8, -45), (-18, -34), (-30, -14),
        (-44, 12), (-61, 47), (-79, 88), (-96, 137),
        (-112, 193), (-124, 251), (-130, 310), (-129, 365),
        (-121, 414), (-106, 455), (-88, 486), (-66, 508),
        (-42, 521), (-20, 527), (0, 529),
    ]

    def catmull_rom(points, samples=10):
        result = []
        for i in range(len(points) - 1):
            p0 = points[max(0, i - 1)]
            p1 = points[i]
            p2 = points[i + 1]
            p3 = points[min(len(points) - 1, i + 2)]
            start = 0 if i == 0 else 1
            for j in range(start, samples + 1):
                t = j / samples
                t2, t3 = t * t, t * t * t
                x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t
                           + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2
                           + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
                y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t
                           + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2
                           + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
                result.append((x, y))
        return result

    left_curve = catmull_rom(body_ctrl)
    right_curve = [(-x, y) for x, y in reversed(left_curve)]
    contour = left_curve + right_curve
    contour_px = [(cx + x * s, cy + y * s) for x, y in contour]

    def y_to_half_width(y_target):
        for (x1, y1), (x2, y2) in zip(body_ctrl, body_ctrl[1:]):
            if y1 <= y_target <= y2:
                t = (y_target - y1) / (y2 - y1) if y2 != y1 else 0
                return abs(x1 + t * (x2 - x1))
        return abs(body_ctrl[-1][0])

    # 弦轴箱：圆润而紧凑，不再形成横向长条。
    d.rounded_rectangle(
        [cx - 27 * s, cy - 228 * s, cx + 27 * s, cy - 176 * s],
        radius=max(2, int(12 * s)), fill=body_color,
    )
    d.ellipse(
        [cx - 21 * s, cy - 231 * s, cx + 21 * s, cy - 199 * s],
        fill=body_color,
    )

    # 四个弦轴分列于琴头两侧，长度只略微超出琴头宽度。
    peg_rows = [(-216, -1), (-193, 1), (-207, 1), (-184, -1)]
    for y, side in peg_rows:
        x0 = cx + side * 22 * s
        x1 = cx + side * 43 * s
        left, right = sorted((x0, x1))
        d.rounded_rectangle(
            [left, cy + y * s - 3 * s, right, cy + y * s + 4 * s],
            radius=max(1, int(2 * s)), fill=detail_color,
        )
        end_x = x1 + side * 4 * s
        d.ellipse(
            [end_x - 4 * s, cy + y * s - 5 * s,
             end_x + 4 * s, cy + y * s + 5 * s],
            fill=detail_color,
        )

    # 琴颈略向下收窄，连接弦轴箱与琴身。
    d.polygon([
        (cx - 24 * s, cy - 180 * s), (cx + 24 * s, cy - 180 * s),
        (cx + 18 * s, cy - 42 * s), (cx - 18 * s, cy - 42 * s),
    ], fill=body_color)
    d.rounded_rectangle(
        [cx - 22 * s, cy - 183 * s, cx + 22 * s, cy - 171 * s],
        radius=max(1, int(3 * s)), fill=detail_color,
    )

    # 琴身及其细边框。
    d.polygon(contour_px, fill=body_color)
    d.line(contour_px + [contour_px[0]], fill=detail_color,
           width=max(1, int(2.8 * s)), joint="curve")

    # 琴颈上的品与琴身上的品，宽度始终落在轮廓内部。
    neck_frets = [-164, -145, -126, -107, -88, -69]
    for y in neck_frets:
        half = 15.5 + (y + 164) * 0.018
        d.rounded_rectangle(
            [cx - half * s, cy + y * s, cx + half * s, cy + (y + 5) * s],
            radius=max(1, int(1.5 * s)), fill=detail_color,
        )

    body_frets = [-10, 27, 66, 108, 153, 202, 254, 309, 363, 412, 452]
    for y in body_frets:
        half = max(10, y_to_half_width(y) * 0.48)
        d.rounded_rectangle(
            [cx - half * s, cy + y * s, cx + half * s, cy + (y + 5) * s],
            radius=max(1, int(1.5 * s)), fill=detail_color,
        )

    # 四根弦贯穿琴颈、琴身直至琴码。
    string_width = max(1, int(round(1.4 * s)))
    for dx in (-12, -4, 4, 12):
        d.line(
            [(cx + dx * s, cy - 178 * s), (cx + dx * s, cy + 472 * s)],
            fill=detail_color, width=string_width,
        )

    # 琴码位于琴身下部，短而稳，不加入中部月牙形装饰。
    d.rounded_rectangle(
        [cx - 58 * s, cy + 462 * s, cx + 58 * s, cy + 487 * s],
        radius=max(2, int(5 * s)), fill=detail_color,
    )
    d.line(
        [(cx - 48 * s, cy + 470 * s), (cx + 48 * s, cy + 470 * s)],
        fill=body_color, width=max(1, int(round(1.3 * s))),
    )
    d.line(
        [(cx - 48 * s, cy + 479 * s), (cx + 48 * s, cy + 479 * s)],
        fill=body_color, width=max(1, int(round(1.3 * s))),
    )


def rounded_mask(size, radius):
    m = Image.new('L', size, 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size[0] - 1, size[1] - 1], radius=radius, fill=255)
    return m


def make_logo():
    W = 2048  # 4x 超采样，最终 512
    img = Image.new('RGBA', (W, W), RED)
    d = ImageDraw.Draw(img)
    # 装饰圆环
    d.ellipse([W * 0.18, W * 0.18, W * 0.82, W * 0.82], outline=GOLD, width=10)
    
    # 琵琶高度 = 829 units，画布高度 = 2048，需要留边距
    # scale = 1600 / 829 ≈ 1.93，使用1.8确保有边距
    # cy定位：琵琶中心在 (-50 + 549) / 2 = 249.5（不含琴头）
    # 实际中心在 (-230 + 549) / 2 = 159.5
    # 要让中心在 W*0.56 = 1146.88，需要 cy = 1146.88 - 159.5 * scale
    scale = 1.8
    cy = W * 0.56 - 159.5 * scale
    
    draw_pipa(d, W / 2, cy, scale, GOLD, RED_DARK)
    mask = rounded_mask((W, W), int(W * 0.22))
    out = Image.new('RGBA', (W, W), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    out = out.resize((512, 512), Image.LANCZOS)
    out.save(os.path.join(OUT, 'pipa-logo.png'))


def make_banner():
    W, H = 2560, 1024  # 4x，最终 1280x512
    img = Image.new('RGBA', (W, H), CREAM)
    d = ImageDraw.Draw(img)
    # 右侧淡色圆衬底
    d.ellipse([W * 0.62, -H * 0.35, W * 1.08, H * 1.35], fill=(243, 232, 230, 255))
    # 梅枝（贴近底部横伸，避开左上方文字区）
    d.line([W * 0.03, H * 0.72, W * 0.24, H * 0.60], fill=RED_DARK, width=8)
    d.line([W * 0.12, H * 0.67, W * 0.18, H * 0.74], fill=RED_DARK, width=6)

    def blossom(x, y, r, color):
        for i in range(5):
            import math
            a = math.radians(i * 72 - 90)
            px, py = x + r * 1.1 * math.cos(a), y + r * 1.1 * math.sin(a)
            d.ellipse([px - r, py - r, px + r, py + r], fill=color)
        d.ellipse([x - r * 0.55, y - r * 0.55, x + r * 0.55, y + r * 0.55], fill=GOLD)

    blossom(W * 0.06, H * 0.70, 18, RED)
    blossom(W * 0.13, H * 0.65, 15, RED)
    blossom(W * 0.20, H * 0.61, 17, RED)
    blossom(W * 0.17, H * 0.73, 12, RED)
    # 右侧琵琶 - 缩小并上移以完整显示
    draw_pipa(d, W * 0.80, H * 0.44, 1.7, RED, GOLD)
    img = img.resize((W // 2, H // 2), Image.LANCZOS)
    img.convert('RGB').save(os.path.join(OUT, 'pipa-banner.png'))


def make_crown():
    """冠军皇冠：金色三点皇冠，透明底"""
    W, H = 1024, 768
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    gold_hi = (226, 185, 110, 255)
    gold_lo = (178, 132, 62, 255)
    # 主体：三点皇冠多边形
    d.polygon([
        (W * 0.10, H * 0.78),
        (W * 0.08, H * 0.30), (W * 0.28, H * 0.55),
        (W * 0.50, H * 0.12),
        (W * 0.72, H * 0.55), (W * 0.92, H * 0.30),
        (W * 0.90, H * 0.78),
    ], fill=gold_hi)
    # 底座
    d.rounded_rectangle([W * 0.10, H * 0.70, W * 0.90, H * 0.88], radius=40, fill=gold_lo)
    # 三个尖顶圆珠
    for x, y in ((W * 0.08, H * 0.26), (W * 0.50, H * 0.08), (W * 0.92, H * 0.26)):
        d.ellipse([x - 46, y - 46, x + 46, y + 46], fill=gold_hi)
    # 底座宝石
    d.ellipse([W * 0.5 - 40, H * 0.79 - 40, W * 0.5 + 40, H * 0.79 + 40], fill=(140, 59, 46, 255))
    img = img.resize((256, 192), Image.LANCZOS)
    img.save(os.path.join(OUT, 'crown.png'))


def make_hero():
    """登录页主视觉：浅色金琵琶立绘 + 淡金光晕，透明底，置于深红面板上"""
    W, H = 1200, 1600
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 淡金光晕
    d.ellipse([W * 0.06, H * 0.10, W * 0.94, H * 0.84], fill=(229, 192, 121, 38))
    light_gold = (229, 192, 121, 255)
    
    # 琵琶边界：Y从-230到555（总高785），X从-179到179（总宽358）
    # 画布高度1600，留出边距，可用高度约1500
    # scale = 1500 / 785 ≈ 1.91，使用1.8确保有边距
    # cy定位：琵琶中心在 (y_min + y_max) / 2 = (-230 + 555) / 2 = 162.5
    # 要让中心在画布中心 H/2 = 800，需要 cy = 800 - 162.5 * scale
    scale = 1.8
    cy = H * 0.5 - 162.5 * scale  # 让琵琶中心对齐画布中心
    
    draw_pipa(d, W / 2, cy, scale, light_gold, RED_DARK)
    img = img.resize((600, 800), Image.LANCZOS)
    img.save(os.path.join(OUT, 'pipa-hero.png'))


if __name__ == '__main__':
    make_logo()
    make_banner()
    make_crown()
    make_hero()
    for f in ('pipa-logo.png', 'pipa-banner.png', 'crown.png', 'pipa-hero.png'):
        p = os.path.join(OUT, f)
        print(f, os.path.getsize(p) // 1024, 'KB')
