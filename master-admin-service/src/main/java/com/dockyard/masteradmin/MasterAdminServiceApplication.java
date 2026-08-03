package com.dockyard.masteradmin;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.cloud.client.loadbalancer.LoadBalanced;
import org.springframework.context.annotation.Bean;
import org.springframework.web.client.RestClient;

/**
 * Master-admin BFF: a MASTER admin logs in and provisions OWNER accounts.
 * auth-service stays the identity store; this service serves the admin console
 * and orchestrates auth-service calls over Eureka (lb://). MASTER is enforced
 * from the gateway-forwarded X-Role header, so no JWT parsing lives here.
 */
@SpringBootApplication
public class MasterAdminServiceApplication {

    public static void main(String[] args) {
        SpringApplication.run(MasterAdminServiceApplication.class, args);
    }

    @Bean
    @LoadBalanced
    public RestClient.Builder loadBalancedRestClientBuilder() {
        return RestClient.builder();
    }
}
