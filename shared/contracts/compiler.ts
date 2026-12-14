export const standards = ['c++11', 'c++14', 'c++17', 'c++20', 'c++23'] as const
export const optimizations = ['-O0', '-O2'] as const

export type CompilerStandard = (typeof standards)[number]
export type CompilerOptimization = (typeof optimizations)[number]
