# 构建阶段
FROM maven:3.9.6-eclipse-temurin-21 AS build
WORKDIR /app
COPY pom.xml .
COPY src ./src
RUN mvn clean package -DskipTests

# 运行阶段
# 钉在 Ubuntu 24.04(noble):不带系统名的 21-jre 会跟着官方换到新系统(2026-11-17 换成 26.04 resolute),
# 下面换的中科大源不给 resolute(403),构建直接失败。要升系统时先确认镜像源支持再改这里。
FROM eclipse-temurin:21-jre-noble
WORKDIR /app

# CI 注入构建标识:镜像 tag 固定是 :latest,没有版本号可比,
# 所以拿这个 commit 跟 GitHub 上 main 的最新 commit 比,判断有没有新版本。
# 本地手工构建不传就是 dev,面板一律不提示更新。
ARG BUILD_COMMIT=dev
ARG BUILD_TIME=""
ENV EAP_BUILD_COMMIT=$BUILD_COMMIT
ENV EAP_BUILD_TIME=$BUILD_TIME

ENV JAVA_OPTS="-Xmx512m -Xms256m -Dfile.encoding=UTF-8 -Duser.timezone=Asia/Shanghai"
ENV LANG=en_US.UTF-8
ENV LANGUAGE=en_US:en
ENV LC_ALL=en_US.UTF-8

# Ubuntu 24.04 起源配置在 /etc/apt/sources.list.d/ubuntu.sources(deb822),老的 sources.list 只剩注释,
# 只改它等于没换源(2026-11-11 GitHub 构建机解析不了 *.ubuntu.com、连续失败才发现)。两处都换;arm64 走 ports
#
# 【2026-12-11 加回退】中科大源也会抽风(403 Forbidden / 连接超时),一挂整个后端镜像就构建不出来,
# 前端能推、后端推不上,面板就一直是旧后端。所以先把原始源备份下来:
# 换源安装失败就恢复官方源再试一次,任意一次成功即可;两次都失败才真报错。
RUN set -eux; \
    for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do \
        if [ -f "$f" ]; then cp "$f" "$f.eapbak"; fi; \
    done; \
    for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do \
        if [ -f "$f" ]; then sed -i -e 's#http://archive.ubuntu.com#http://mirrors.ustc.edu.cn#g' \
            -e 's#http://security.ubuntu.com#http://mirrors.ustc.edu.cn#g' \
            -e 's#http://ports.ubuntu.com#http://mirrors.ustc.edu.cn#g' "$f"; fi; \
    done; \
    if apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-dejavu; then \
        echo "== EAP: 中科大源安装成功 =="; \
    else \
        echo "== EAP: 中科大源不可用,恢复官方源重试 =="; \
        for f in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources; do \
            if [ -f "$f.eapbak" ]; then cp "$f.eapbak" "$f"; rm -f "$f.eapbak"; fi; \
        done; \
        apt-get update; \
        apt-get install -y --no-install-recommends fontconfig fonts-dejavu; \
    fi; \
    apt-get clean; \
    rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.eapbak /etc/apt/sources.list.d/ubuntu.sources.eapbak

COPY --from=build /app/target/*.jar app.jar
EXPOSE 6365

ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /app/app.jar"]
