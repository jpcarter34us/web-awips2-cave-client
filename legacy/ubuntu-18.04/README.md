# Web CAVE on Ubuntu 18.04

For Docker 20.10.21 and docker-compose 1.17.1 as packaged by 18.04. Copy the whole project to the host, then:

    sudo apt-get update && sudo apt-get install docker.io docker-compose
    cd legacy/ubuntu-18.04
    cp .env.example .env               # optional; set WEB_CAVE_BIND=0.0.0.0 for a server without a local browser
    sudo docker-compose up -d --build  # then open http://localhost:8765
    sudo docker-compose logs -f

The `.env` in this folder is the one used, not the one in the project root. Put `LC_ALL=C.UTF-8` in front of
`docker-compose` if it complains about the locale.

Differences from the main setup: compose file format 2.3, Debian 11 base images and `numpy<2.3`. The application is the same.
18.04 and Debian 11 are both out of standard support, so keep this on a trusted network.
