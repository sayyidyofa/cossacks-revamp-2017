#ifndef VERTEX_JSON_MINI_H
#define VERTEX_JSON_MINI_H

#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include <vector>

namespace vjson {

enum class Type { Null, Bool, Number, String, Array, Object };

struct Value {
  Type type = Type::Null;
  bool boolVal = false;
  double numVal = 0.0;
  std::string strVal;
  std::vector<Value> arrVal;
  std::map<std::string, Value> objVal;

  bool isNull() const { return type == Type::Null; }
  bool isObject() const { return type == Type::Object; }
  bool isArray() const { return type == Type::Array; }
  bool isString() const { return type == Type::String; }
  bool isNumber() const { return type == Type::Number; }
  bool isBool() const { return type == Type::Bool; }

  const Value* get(const char* key) const {
    if (type != Type::Object) return nullptr;
    auto it = objVal.find(key);
    return it == objVal.end() ? nullptr : &it->second;
  }

  std::string getString(const char* key, const char* fallback = "") const {
    const Value* v = get(key);
    return (v && v->isString()) ? v->strVal : std::string(fallback);
  }

  int getInt(const char* key, int fallback = 0) const {
    const Value* v = get(key);
    return (v && v->isNumber()) ? static_cast<int>(v->numVal) : fallback;
  }

  bool getBool(const char* key, bool fallback = false) const {
    const Value* v = get(key);
    return (v && v->isBool()) ? v->boolVal : fallback;
  }
};

class Parser {
 public:
  explicit Parser(const char* src, size_t len) : p_(src), end_(src + len) {}

  bool parse(Value& out) {
    skipWs();
    if (!parseValue(out)) return false;
    skipWs();
    return p_ == end_;
  }

 private:
  const char* p_;
  const char* end_;

  void skipWs() {
    while (p_ < end_ && (*p_ == ' ' || *p_ == '\t' || *p_ == '\r' || *p_ == '\n')) {
      ++p_;
    }
  }

  bool parseValue(Value& out) {
    skipWs();
    if (p_ >= end_) return false;
    char c = *p_;
    if (c == '{') return parseObject(out);
    if (c == '[') return parseArray(out);
    if (c == '"') {
      out = Value{};
      out.type = Type::String;
      return parseString(out.strVal);
    }
    if (c == 't' && end_ - p_ >= 4 && std::memcmp(p_, "true", 4) == 0) {
      p_ += 4;
      out = Value{};
      out.type = Type::Bool;
      out.boolVal = true;
      return true;
    }
    if (c == 'f' && end_ - p_ >= 5 && std::memcmp(p_, "false", 5) == 0) {
      p_ += 5;
      out = Value{};
      out.type = Type::Bool;
      out.boolVal = false;
      return true;
    }
    if (c == 'n' && end_ - p_ >= 4 && std::memcmp(p_, "null", 4) == 0) {
      p_ += 4;
      out = Value{};
      out.type = Type::Null;
      return true;
    }
    if (c == '-' || std::isdigit(static_cast<unsigned char>(c))) {
      return parseNumber(out);
    }
    return false;
  }

  bool parseString(std::string& out) {
    if (p_ >= end_ || *p_ != '"') return false;
    ++p_;
    out.clear();
    while (p_ < end_) {
      char c = *p_++;
      if (c == '"') return true;
      if (c == '\\') {
        if (p_ >= end_) return false;
        char e = *p_++;
        switch (e) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            if (end_ - p_ < 4) return false;
            unsigned int cp = 0;
            for (int i = 0; i < 4; ++i) {
              char h = p_[i];
              cp <<= 4;
              if (h >= '0' && h <= '9') cp |= (h - '0');
              else if (h >= 'a' && h <= 'f') cp |= (h - 'a' + 10);
              else if (h >= 'A' && h <= 'F') cp |= (h - 'A' + 10);
              else return false;
            }
            p_ += 4;
            if (cp < 0x80) out.push_back(static_cast<char>(cp));
            else out.push_back('?');
            break;
          }
          default:
            out.push_back(e);
            break;
        }
      } else {
        out.push_back(c);
      }
    }
    return false;
  }

  bool parseNumber(Value& out) {
    const char* start = p_;
    if (*p_ == '-') ++p_;
    if (p_ >= end_ || !std::isdigit(static_cast<unsigned char>(*p_))) return false;
    while (p_ < end_ && std::isdigit(static_cast<unsigned char>(*p_))) ++p_;
    if (p_ < end_ && *p_ == '.') {
      ++p_;
      while (p_ < end_ && std::isdigit(static_cast<unsigned char>(*p_))) ++p_;
    }
    if (p_ < end_ && (*p_ == 'e' || *p_ == 'E')) {
      ++p_;
      if (p_ < end_ && (*p_ == '+' || *p_ == '-')) ++p_;
      while (p_ < end_ && std::isdigit(static_cast<unsigned char>(*p_))) ++p_;
    }
    std::string numStr(start, p_);
    out = Value{};
    out.type = Type::Number;
    out.numVal = std::strtod(numStr.c_str(), nullptr);
    return true;
  }

  bool parseArray(Value& out) {
    ++p_;
    out = Value{};
    out.type = Type::Array;
    skipWs();
    if (p_ < end_ && *p_ == ']') {
      ++p_;
      return true;
    }
    while (p_ < end_) {
      Value item;
      if (!parseValue(item)) return false;
      out.arrVal.push_back(std::move(item));
      skipWs();
      if (p_ < end_ && *p_ == ',') {
        ++p_;
        continue;
      }
      if (p_ < end_ && *p_ == ']') {
        ++p_;
        return true;
      }
      return false;
    }
    return false;
  }

  bool parseObject(Value& out) {
    ++p_;
    out = Value{};
    out.type = Type::Object;
    skipWs();
    if (p_ < end_ && *p_ == '}') {
      ++p_;
      return true;
    }
    while (p_ < end_) {
      skipWs();
      std::string key;
      if (!parseString(key)) return false;
      skipWs();
      if (p_ >= end_ || *p_ != ':') return false;
      ++p_;
      Value val;
      if (!parseValue(val)) return false;
      out.objVal[std::move(key)] = std::move(val);
      skipWs();
      if (p_ < end_ && *p_ == ',') {
        ++p_;
        continue;
      }
      if (p_ < end_ && *p_ == '}') {
        ++p_;
        return true;
      }
      return false;
    }
    return false;
  }
};

inline bool parse(const std::string& input, Value& out) {
  Parser parser(input.data(), input.size());
  return parser.parse(out);
}

inline void appendEscaped(std::string& dst, const char* s) {
  dst.push_back('"');
  if (s) {
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(s); *p; ++p) {
      unsigned char c = *p;
      if (c == '"') dst += "\\\"";
      else if (c == '\\') dst += "\\\\";
      else if (c == '\n') dst += "\\n";
      else if (c == '\r') dst += "\\r";
      else if (c == '\t') dst += "\\t";
      else if (c < 0x20) dst.push_back(' ');
      else dst.push_back(static_cast<char>(c));
    }
  }
  dst.push_back('"');
}

}  // namespace vjson

#endif  // VERTEX_JSON_MINI_H
