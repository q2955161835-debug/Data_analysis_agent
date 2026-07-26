"""共享文本清洗工具：按 XML 1.0 合法字符正向白名单过滤用户可控文本。

历史教训（见 doc/进展记录 相关条目）：这条清洗逻辑最早只在 report.py 内部按黑名单
枚举“已知会出问题的字符”，先后漏过 0x00-0x1F 控制字符之外的 0xFFFE/0xFFFF 非字符、
0xD800-0xDFFF 孤立代理区——每次都是漏了一种字符类别才补一次。现改为正向白名单
（W3C XML 1.0 Char 产生式），一次性覆盖全部问题字符类别，且未来任何新出现的脏字符
都自动落在白名单之外而被过滤，不需要再补枚举。

清洗时机分两处，缺一不可：
- 输入侧（schemas.py 的 SafeText）：请求体里的用户自由文本一入站就清洗，绝大多数
  脏字符请求在这里就已经变干净，不再往下游传播。
- 输出侧（main.py 的 SafeJSONResponse）：即使输入侧漏了某个字段/某条路径，响应
  渲染阶段仍不能因为编码问题变成 500——这是最后一道防线，不依赖输入侧是否覆盖全。
"""


def _is_xml_char(cp: int) -> bool:
    """单个 Unicode 码点是否是 XML 1.0 合法字符。"""
    return (
        cp in (0x09, 0x0A, 0x0D)  # tab / LF / CR
        or 0x20 <= cp <= 0xD7FF  # 不含 0x00-0x1F 控制字符（tab/LF/CR 已单列）
        or 0xE000 <= cp <= 0xFFFD  # 不含 0xD800-0xDFFF 代理区、0xFFFE/0xFFFF 非字符
        or 0x10000 <= cp <= 0x10FFFF  # 增补平面（含完整 emoji 等）
    )


def xml_safe(text) -> str:
    """按 XML 1.0 合法字符正向白名单清洗文本，保证下游无论是 python-docx/lxml
    写入 XML 文档，还是 json.dumps 序列化 HTTP 响应，都不会因非法码点（控制字符、
    非字符、孤立代理）抛出 ValueError/UnicodeEncodeError。逐字符过滤，文本量不大
    时性能可接受。"""
    return "".join(ch for ch in str(text) if _is_xml_char(ord(ch)))
