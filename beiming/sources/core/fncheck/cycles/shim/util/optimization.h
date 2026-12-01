/* 代替 Cycles 的 util/optimization.h（经 -I 先于 Cycles 源码找到）：不定义 __KERNEL_SSE__ 一族，标准答案程序在 x86-64 与
 * arm64 上都走不带 SSE 的那一支，即 Cycles 显卡内核走的那一支，也是我方 WGSL 照着移植的那一支。
 * 原文件在 x86-64 上无条件打开 SSE4.2，那一支有的地方与显卡算法不同：float3 的 fmod 是「a − trunc(a / b)·b」，乘积先舍入再减，
 * |a| 上亿时差出几十（噪声纹理的高倍频坐标到 1e9，落到别的格点上，整个倍频不同），标量那一支是 fmodf，精确。
 * 两台机器的标准答案因此逐位一致，不再随编译机器的指令集变。 */
#pragma once
