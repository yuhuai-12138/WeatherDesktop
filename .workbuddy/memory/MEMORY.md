WeatherDesktop 网络请求约定：用户机器常年开启 clash 本地代理（用户级 HTTP_PROXY/HTTPS_PROXY 环境变量，端口会变），clash 对部分境外 API（如 open-meteo）TLS 握手易超时而直连稳定。所有新增网络请求必须走 fetchJSONWith（自带代理失败直连重试），不要裸用 http.Client。
