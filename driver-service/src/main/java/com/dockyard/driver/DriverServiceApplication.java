package com.dockyard.driver;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.cloud.client.loadbalancer.LoadBalanced;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.web.client.RestClient;

/**
 * Driver-facing backend-for-frontend: serves the driver web app (static
 * resources at /) and orchestrates auth-service + garage-service calls so the
 * driver page only ever talks to this one service (through the gateway).
 */
@SpringBootApplication
@EnableScheduling   // session reaper
public class DriverServiceApplication {

    public static void main(String[] args) {
        SpringApplication.run(DriverServiceApplication.class, args);
    }

    /** Resolves lb://auth-service and lb://garage-service via Eureka. */
    @Bean
    @LoadBalanced
    public RestClient.Builder loadBalancedRestClientBuilder() {
        return RestClient.builder();
    }
}
