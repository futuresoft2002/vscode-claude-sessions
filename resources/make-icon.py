#!/usr/bin/env python3
"""아이콘 생성기. resources/icon.png 와 resources/icon.svg 를 만든다.

  python3 resources/make-icon.py

- icon.png : 마켓플레이스용 256px. 테라코타 타일 + 크림 버스트 + 우상단 S 배지
- icon.svg : 액티비티바용 24px 모노크롬. 버스트만 — 16px 에서 배지는 얼룩이 되고
             currentColor 단색이라 배지의 2색 대비가 성립하지 않는다

Pillow 만 있으면 된다. 폰트는 시스템 sans-serif bold 를 찾아 쓴다.
"""
import math
import os
import sys

from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))

TERRA = (203, 110, 81)          # 타일
CREAM = (243, 240, 232)         # 마크·배지

TILE_R = 0.235                  # 타일 모서리 반지름 (size 비율)
MARK_C = (0.455, 0.545)         # 버스트 중심 — 배지 자리를 비우려 좌하로 밀었다
MARK_R = 0.325                  # 버스트 반지름
BADGE = dict(x=0.755, y=0.245, r=0.160, ring=0.032)

# 광선 각도와 길이비. 등간격을 깨서 눈꽃 인상을 없앴다.
ANGLES = [-90, -56, -23, 11, 44, 76, 108, 141, 172, 205, 238]
LENS = [1.00, 0.86, 1.00, 0.84, 0.97, 0.88, 1.00, 0.85, 0.96, 0.89, 0.93]
WF = 0.070                      # PNG 광선 폭 (반지름 비율)
SVG_WF = 0.085                  # SVG 는 소형 렌더라 조금 더 굵게

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
]

SS = 8                          # 슈퍼샘플링 배율
OUT = 256


def font(size):
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    sys.exit("볼드 sans 폰트를 못 찾았다. FONT_CANDIDATES 에 경로를 추가할 것.")


def blade(d, cx, cy, ang, r1, w, fill, steps=48):
    """중심에서 뾰족하게 나와 55% 지점부터 최대폭을 유지하고 둥글게 끝나는 광선."""
    a = math.radians(ang)
    ux, uy = math.cos(a), math.sin(a)
    px, py = -uy, ux
    left, right = [], []
    for i in range(steps + 1):
        t = i / steps
        hw = w * min(1.0, (t / 0.55) ** 0.7)
        x, y = cx + ux * r1 * t, cy + uy * r1 * t
        left.append((x + px * hw, y + py * hw))
        right.append((x - px * hw, y - py * hw))
    d.polygon(left + right[::-1], fill=fill)
    tx, ty = cx + ux * r1, cy + uy * r1
    d.ellipse([tx - w, ty - w, tx + w, ty + w], fill=fill)


def burst(d, cx, cy, R, fill, avoid=None):
    """avoid=(x, y, r) 이면 그 원에 닿는 광선을 원 앞에서 끊는다.

    안 끊으면 광선이 배지 뒤로 빠져나와 막대사탕처럼 보인다.
    """
    w = R * WF
    for ang, lf in zip(ANGLES, LENS):
        r1 = R * lf
        if avoid:
            bx, by, br = avoid
            a = math.radians(ang)
            ux, uy = math.cos(a), math.sin(a)
            dx, dy = bx - cx, by - cy
            t = dx * ux + dy * uy                 # 배지 중심의 광선축 투영
            perp2 = (dx * dx + dy * dy) - t * t   # 축까지 수직거리의 제곱
            rr = br + w                           # 광선 두께만큼 여유
            if t > 0 and perp2 < rr * rr:
                r1 = min(r1, t - math.sqrt(rr * rr - perp2))
        if r1 < R * 0.22:                         # 뭉툭한 조각은 버린다
            continue
        blade(d, cx, cy, ang, r1, w, fill)


def make_png(size):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * TILE_R), fill=TERRA)

    bx, by = size * BADGE["x"], size * BADGE["y"]
    br, ring = size * BADGE["r"], size * BADGE["ring"]
    burst(d, size * MARK_C[0], size * MARK_C[1], size * MARK_R, CREAM,
          avoid=(bx, by, br + ring))

    # 링은 타일 색이다. 배지와 마크 사이에 숨 쉴 틈을 만든다
    d.ellipse([bx - br - ring, by - br - ring, bx + br + ring, by + br + ring], fill=TERRA)
    d.ellipse([bx - br, by - br, bx + br, by + br], fill=CREAM)

    f = font(int(br * 1.62))
    box = d.textbbox((0, 0), "S", font=f)
    d.text((bx - (box[0] + box[2]) / 2, by - (box[1] + box[3]) / 2), "S", font=f, fill=TERRA)
    return img


def svg_blade(cx, cy, ang, r1, w):
    """광선 하나를 베지어 2개 + 반원 호 1개로. 폴리곤보다 파일이 7배 작다."""
    a = math.radians(ang)
    ux, uy = math.cos(a), math.sin(a)
    px, py = -uy, ux
    tip = (cx + ux * r1, cy + uy * r1)
    ctl = (cx + ux * r1 * 0.50, cy + uy * r1 * 0.50)
    off = lambda p, s: (p[0] + px * w * s, p[1] + py * w * s)
    c1, c2 = off(ctl, 0.95), off(ctl, -0.95)
    t1, t2 = off(tip, 1.0), off(tip, -1.0)
    n = lambda p: f"{p[0]:.2f},{p[1]:.2f}"
    # sweep 0 이라야 호가 바깥쪽으로 돈다. 1 이면 끝이 안쪽으로 파인다
    return (f"M{cx:.2f},{cy:.2f} Q{n(c1)} {n(t1)} A{w:.2f},{w:.2f} 0 0 0 {n(t2)} "
            f"Q{n(c2)} {cx:.2f},{cy:.2f} Z")


def make_svg(size=24, R=10.6):
    c = size / 2
    paths = " ".join(svg_blade(c, c, ang, R * lf, R * SVG_WF)
                     for ang, lf in zip(ANGLES, LENS))
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" '
            f'fill="currentColor">\n  <path d="{paths}"/>\n</svg>\n')


if __name__ == "__main__":
    png = os.path.join(HERE, "icon.png")
    make_png(OUT * SS).resize((OUT, OUT), Image.LANCZOS).save(png)
    print(f"{png}  {OUT}x{OUT}")

    svg = os.path.join(HERE, "icon.svg")
    with open(svg, "w") as fh:
        fh.write(make_svg())
    print(f"{svg}  {os.path.getsize(svg)} bytes")
